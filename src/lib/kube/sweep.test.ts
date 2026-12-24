import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { parseChanges } from './changes';
import { Sweep } from './sweep';
import type { KubeTransport } from './transport';
import { Expired, Forbidden, type KubeObject, type WatchEvent } from './types';

const PODS = { group: '', version: 'v1', resource: 'pods' };
const pod = (name: string, version: number, phase = 'Running'): KubeObject => ({
	metadata: { name, namespace: 'a', resourceVersion: String(version) },
	status: { phase }
});
const thirty = Array.from({ length: 30 }, (_, i) => pod(`p${i}`, i));

/** A transport that counts what it is asked, and answers what the test says. */
function bench(options: { items?: KubeObject[]; more?: number } = {}) {
	const asked: string[] = [];
	const world = {
		items: options.items ?? thirty,
		changes: (): WatchEvent[] => [],
		list: (): void => {}
	};
	const transport = {
		async list() {
			asked.push('list');
			world.list();
			return {
				metadata: {
					resourceVersion: '100',
					...(options.more ? { continue: 'x', remainingItemCount: options.more } : {})
				},
				items: world.items
			};
		},
		async changes(_gvr: unknown, { resourceVersion }: { resourceVersion?: string }) {
			asked.push(`changes since ${resourceVersion}`);
			return world.changes();
		}
	} as unknown as KubeTransport;
	return { asked, world, sweep: new Sweep(transport) };
}

const phases = (items: KubeObject[]) =>
	Object.fromEntries(items.map((p) => [p.metadata.name, p.status.phase]));

beforeEach(() => {
	mock.timers.reset();
	mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
});

test('the second read asks only for what changed, and applies it', async () => {
	const { asked, world, sweep } = bench();
	assert.equal((await sweep.read(PODS, {})).items.length, 30);

	world.changes = () => [
		{ type: 'MODIFIED', object: pod('p1', 101, 'Failed') },
		{ type: 'DELETED', object: pod('p2', 102) },
		{ type: 'ADDED', object: pod('new', 103, 'Pending') },
		{ type: 'BOOKMARK', resourceVersion: '110' }
	];
	const { items } = await sweep.read(PODS, {});
	assert.equal(items.length, 30);
	const after = phases(items);
	assert.equal(after.p1, 'Failed');
	assert.equal(after.p2, undefined);
	assert.equal(after.new, 'Pending');

	world.changes = () => [];
	await sweep.read(PODS, {});
	assert.deepEqual(asked, ['list', 'changes since 100', 'changes since 110']);
});

test('changes that cannot be told in full are replaced by a new list', async () => {
	for (const failure of [new Expired(), new SyntaxError('cut short'), new TypeError('network')]) {
		const { asked, world, sweep } = bench();
		await sweep.read(PODS, {});
		world.changes = () => {
			throw failure;
		};
		world.items = [...thirty, pod('late', 120)];
		assert.equal((await sweep.read(PODS, {})).items.length, 31);
		assert.deepEqual(asked, ['list', 'changes since 100', 'list']);
	}
});

test('a cluster that stopped answering throws: the last known list is never served', async () => {
	const { world, sweep } = bench();
	await sweep.read(PODS, {});
	const dead = () => {
		throw new TypeError('network');
	};
	world.changes = dead;
	world.list = dead;
	await assert.rejects(sweep.read(PODS, {}), /network/);
	await assert.rejects(sweep.read(PODS, {}), /network/);
});

test('an identity that may list and not watch is asked once', async () => {
	const { asked, world, sweep } = bench();
	world.changes = () => {
		throw new Forbidden();
	};
	for (let i = 0; i < 4; i++) await sweep.read(PODS, {});
	assert.deepEqual(asked, ['list', 'changes since 100', 'list', 'list', 'list']);
});

test('a list cut at its limit says so, and is never followed', async () => {
	const { asked, sweep } = bench({ more: 240 });
	assert.equal((await sweep.read(PODS, { limit: 30 })).left, 240);
	await sweep.read(PODS, { limit: 30 });
	assert.deepEqual(asked, ['list', 'list']);
});

test('small collections, and every collection after ten minutes, are listed', async () => {
	const small = bench({ items: thirty.slice(0, 5) });
	await small.sweep.read(PODS, {});
	await small.sweep.read(PODS, {});
	assert.deepEqual(small.asked, ['list', 'list']);

	const { asked, sweep } = bench();
	await sweep.read(PODS, {});
	mock.timers.tick(11 * 60_000);
	await sweep.read(PODS, {});
	assert.deepEqual(asked, ['list', 'list']);
});

test('another namespace is another collection, and a reset forgets them all', async () => {
	const { asked, sweep } = bench();
	await sweep.read(PODS, { namespace: 'a' });
	await sweep.read(PODS, { namespace: 'b' });
	sweep.reset();
	await sweep.read(PODS, { namespace: 'a' });
	assert.deepEqual(asked, ['list', 'list', 'list']);
});

test('a change feed is read whole or not at all', () => {
	const line = JSON.stringify({ type: 'ADDED', object: pod('p', 1) });
	assert.equal(parseChanges(`${line}\n${line}\n`).length, 2);
	assert.throws(() => parseChanges(`${line}\n${line.slice(0, 20)}`), SyntaxError);
	assert.throws(
		() => parseChanges(JSON.stringify({ type: 'ERROR', object: { code: 410, message: 'old' } })),
		Expired
	);
});
