import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { load } from 'js-yaml';
import { actionsFor } from '$lib/kube/actions';
import { editableYaml, parseEdited } from '$lib/kube/edit';
import { chainAround } from '$lib/kube/graph';
import { healthOf } from '$lib/kube/health';
import { gvrOf, resolveResource } from '$lib/kube/discovery';
import type { ApiResourceIndex, KubeObject, ListResult } from '$lib/kube/types';
import { AppState } from '$lib/stores/app.svelte';
import { ClusterGraph } from '$lib/stores/graph.svelte';
import { Overview } from '$lib/stores/overview.svelte';
import { FAULTS } from './faults';
import { createDemoTransport, type DemoTransport } from './transport';

/**
 * The demo is played through the application's own code: the home screen has
 * to show each fault, and the gestures it offers have to repair it.
 */

const NOW = Date.parse('2026-03-02T09:12:20Z');

// The health rules read the clock: it has to be the cluster's.
beforeEach(() => {
	mock.timers.reset();
	mock.timers.enable({ apis: ['Date'], now: NOW });
});

type Bench = {
	transport: DemoTransport;
	index: ApiResourceIndex;
	/** What `kubectl edit` is in the app: open the YAML, change it, save. */
	edit: (
		type: string,
		ns: string | undefined,
		name: string,
		from: string,
		to: string
	) => Promise<void>;
	act: (
		type: string,
		ns: string | undefined,
		name: string,
		id: string,
		value?: number
	) => Promise<void>;
	pass: (seconds: number) => void;
	repaired: () => string[];
};

async function bench(): Promise<Bench> {
	const transport = createDemoTransport({ delay: 0, now: NOW });
	const index = await transport.discovery();
	const gvr = (type: string) => gvrOf(resolveResource(index, type)!);
	const cluster = transport.cluster()!;
	return {
		transport,
		index,
		pass(seconds) {
			cluster.advance(seconds);
			mock.timers.setTime(cluster.now);
		},
		repaired: () => FAULTS.filter((f) => f.repaired(cluster)).map((f) => f.id),
		async edit(type, ns, name, from, to) {
			const object = await transport.get(gvr(type), name, ns);
			const yaml = editableYaml(object);
			assert.ok(yaml.includes(from), `${type}/${name} says "${from}"`);
			await transport.update(gvr(type), parseEdited(yaml.replaceAll(from, to), object));
		},
		async act(type, ns, name, id, value) {
			const object = await transport.get(gvr(type), name, ns);
			const action = actionsFor(object, gvr(type)).find((a) => a.id === id);
			assert.ok(action, `${id} is offered on ${type}/${name}`);
			await action.run({ transport, gvr: gvr(type), object, value });
		}
	};
}

async function home(context: string): Promise<{ app: AppState; overview: Overview }> {
	const transport = createDemoTransport({ delay: 0, now: NOW });
	await transport.useContext(context);
	const app = new AppState(transport);
	await app.load();
	const overview = new Overview(app);
	await overview.refresh();
	return { app, overview };
}

test('the home screen shows every fault, and the consequences', async () => {
	const { overview } = await home('harbour');
	assert.equal(overview.error, undefined);
	assert.equal(overview.coverage?.read, overview.coverage?.total);
	const failing = overview.findings.map((f) => `${f.kind}/${f.namespace ?? ''}/${f.name}`);
	for (const expected of [
		/^Pod\/payments\/ledger-/,
		/^Pod\/booking\/seatmap-/,
		/^Pod\/notices\/mailer-/,
		/^ExternalSecret\/notices\/mailer$/,
		/^Pod\/timetable\/import-/,
		/^PersistentVolumeClaim\/crew\/photos$/,
		/^Certificate\/timetable\/planner-tls$/,
		/^HelmRelease\/monitoring\/kestrel$/,
		/^Node\/\/quay-2$/,
		/^Job\/notices\/digest-/,
		/^Kustomization\/flux-system\/payments$/,
		/^Kustomization\/flux-system\/booking$/
	]) {
		assert.ok(
			failing.some((f) => expected.test(f)),
			`${expected} is on the home screen`
		);
	}
	assert.ok(overview.events.length >= 9);
	assert.ok(overview.capacity?.metricsAvailable && overview.capacity.diskAvailable);
});

test('nothing repairs itself: ten minutes later the same faults are there', async () => {
	const b = await bench();
	assert.deepEqual(b.repaired(), []);
	b.pass(600);
	assert.deepEqual(b.repaired(), []);
});

const REPAIRS: Record<string, (b: Bench) => Promise<void>> = {
	ledger: (b) => b.edit('deployments', 'payments', 'ledger', 'memory: 256Mi', 'memory: 512Mi'),
	seatmap: (b) => b.edit('deployments', 'booking', 'seatmap', '1.9.O', '1.9.0'),
	mailer: (b) => b.edit('externalsecrets', 'notices', 'mailer', 'smtp-pasword', 'smtp-password'),
	import: (b) => b.edit('deployments', 'timetable', 'import', "cpu: '6'", "cpu: '1'"),
	photos: (b) =>
		b.edit(
			'storageclasses',
			undefined,
			'replicated',
			'metadata:\n',
			"metadata:\n  annotations:\n    storageclass.kubernetes.io/is-default-class: 'true'\n"
		),
	certificate: (b) => b.edit('certificates', 'timetable', 'planner-tls', 'tidse', 'tides'),
	kestrel: (b) =>
		b.edit('helmreleases', 'monitoring', 'kestrel', 'replicaCount: two', 'replicaCount: 2'),
	pressure: (b) => b.act('deployments', 'timetable', 'planner', 'scale', 1),
	digest: async (b) => {
		const jobs = (await b.transport.list(gvrOf(resolveResource(b.index, 'jobs')!), {
			namespace: 'notices',
			format: 'object'
		})) as ListResult;
		const failed = jobs.items.find((j) => j.status?.failed)!;
		await b.act('jobs', 'notices', failed.metadata.name, 'delete');
	}
};

test('every fault has a repair, and a repair for each is tested', () => {
	assert.deepEqual(Object.keys(REPAIRS).sort(), FAULTS.map((f) => f.id).sort());
});

for (const { id } of FAULTS) {
	test(`${id}: the gesture the app offers repairs it, and only it`, async () => {
		const b = await bench();
		await REPAIRS[id](b);
		b.pass(120);
		assert.deepEqual(b.repaired(), [id]);
	});
}

test('everything repaired reads "all clear", Flux included', async () => {
	const b = await bench();
	for (const { id } of FAULTS) await REPAIRS[id](b);
	b.pass(90);
	await b.act('kustomizations', 'flux-system', 'payments', 'reconcile');
	b.pass(5);
	await b.act('kustomizations', 'flux-system', 'booking', 'reconcile');
	b.pass(5);

	const app = new AppState(b.transport);
	await app.load();
	const overview = new Overview(app);
	await overview.refresh();
	assert.deepEqual(
		overview.findings.filter((f) => f.health.tone !== 'progressing'),
		[]
	);
});

test('the healthy cluster is all clear and says it has no live metrics', async () => {
	const { app, overview } = await home('lighthouse');
	assert.deepEqual(overview.findings, []);
	assert.equal(overview.coverage?.read, overview.coverage?.total);
	assert.equal(overview.capacity?.metricsAvailable, false);
	assert.equal(resolveResource(app.discovery!, 'kustomizations'), undefined);
});

test('the visitor gets a partial reading, and no button that would be refused', async () => {
	const { app, overview } = await home('harbour-visitor');
	assert.ok(overview.coverage!.refused.includes('nodes'));
	assert.ok(overview.coverage!.read > 0);
	const deployments = gvrOf(resolveResource(app.discovery!, 'deployments')!);
	assert.equal(app.permissions.allows('list', deployments), true);
	assert.equal(app.permissions.allows('patch', deployments), false);
	await assert.rejects(
		app.transport.patch(deployments, 'web', 'booking', { spec: { replicas: 0 } }, 'merge', 'scale'),
		/cannot patch resource "deployments\/scale"/
	);
});

test('an unreachable cluster fails, and never reads as a healthy one', async () => {
	const transport = createDemoTransport({ delay: 0, now: NOW });
	await transport.useContext('breakwater');
	const pods = { group: '', version: 'v1', resource: 'pods' };
	await assert.rejects(transport.list(pods, {}), /no route to host/);
	await assert.rejects(
		transport.watch(pods, {}, new AbortController().signal)[Symbol.asyncIterator]().next(),
		/no route to host/
	);
});

test('a save over somebody else’s change is refused', async () => {
	const { transport } = await bench();
	const gvr = { group: 'apps', version: 'v1', resource: 'deployments' };
	const mine = await transport.get(gvr, 'web', 'booking');
	await transport.patch(gvr, 'web', 'booking', { spec: { replicas: 4 } }, 'merge', 'scale');
	mine.spec.replicas = 2;
	await assert.rejects(transport.update(gvr, mine), { code: 409 });
});

test('mistakes are refused in the apiserver’s words', async () => {
	const b = await bench();
	await assert.rejects(
		b.edit('deployments', 'payments', 'ledger', 'memory: 256Mi', 'memory: lots'),
		/quantities must match/
	);
	await assert.rejects(
		b.edit(
			'persistentvolumeclaims',
			'crew',
			'photos',
			'resources:',
			'storageClassName: replicated\n  resources:'
		),
		/spec is immutable after creation/
	);
});

test('a watch resumes where the list stopped, in the same table', async () => {
	const b = await bench();
	const pods = { group: '', version: 'v1', resource: 'pods' };
	const opts = { namespace: 'booking', labelSelector: 'app.kubernetes.io/name=api' };
	const table = (await b.transport.list(pods, opts)) as {
		metadata: { resourceVersion: string };
		rows: unknown[];
	};
	assert.equal(table.rows.length, 2);

	const stop = new AbortController();
	const seen: Array<{ type: string; status: unknown }> = [];
	const watching = (async () => {
		for await (const event of b.transport.watch(
			pods,
			{ ...opts, resourceVersion: table.metadata.resourceVersion },
			stop.signal
		)) {
			if (event.type === 'BOOKMARK' || event.type === 'ERROR') continue;
			const row = (event.object as unknown as { rows: Array<{ cells: unknown[] }> }).rows[0];
			seen.push({ type: event.type, status: row.cells[2] });
			if (event.type === 'DELETED') return;
		}
	})();
	const [first] = b.transport
		.cluster()!
		.store.list('/pods', 'booking')
		.filter((p) => p.metadata.name.startsWith('api-'));
	await b.transport.delete(pods, first.metadata.name, 'booking');
	b.pass(12);
	await watching;
	stop.abort();
	assert.deepEqual(seen[0], { type: 'MODIFIED', status: 'Terminating' });
	assert.ok(
		seen.some((e) => e.type === 'ADDED'),
		'its replacement arrives'
	);
});

test('the logs of a killed container are found under "previous"', async () => {
	const { transport } = await bench();
	const pod = transport
		.cluster()!
		.store.list('/pods', 'payments')
		.find((p) => p.metadata.name.startsWith('ledger-')) as KubeObject;
	assert.equal(healthOf(pod).label, 'CrashLoopBackOff');
	const ref = { namespace: 'payments', pod: pod.metadata.name };
	const lines: string[] = [];
	for await (const line of transport.logs(
		ref,
		{ previous: true, follow: false },
		new AbortController().signal
	))
		lines.push(line);
	assert.match(lines.at(-1)!, /heap=252Mi/);
	const web = transport
		.cluster()!
		.store.list('/pods', 'booking')
		.find((p) => p.metadata.name.startsWith('api-'))!;
	await assert.rejects(async () => {
		for await (const _ of transport.logs(
			{ namespace: 'booking', pod: web.metadata.name },
			{ previous: true },
			new AbortController().signal
		));
	}, /previous terminated container/);
});

test('a manifest read back is valid YAML with its status', async () => {
	const { transport } = await bench();
	const object = await transport.get(
		{ group: 'apps', version: 'v1', resource: 'deployments' },
		'ledger',
		'payments'
	);
	const parsed = load(editableYaml(object)) as KubeObject;
	assert.equal(parsed.kind, 'Deployment');
	assert.equal(parsed.status.readyReplicas, 0);
});

test('the graph of a pod starts at the Git repository, one namespace being read', async () => {
	const { app } = await home('harbour');
	const cluster = new ClusterGraph(app);
	await cluster.load('payments');
	assert.deepEqual(cluster.skipped, []);
	const pod = cluster
		.build('node', Infinity)
		.nodes.find((n) => n.kind === 'Pod' && n.name.startsWith('ledger-'))!;
	const chain = chainAround(cluster.build('node', Infinity, pod.id), pod.id);
	const kinds = chain.nodes.map((n) => n.kind);
	for (const kind of ['ReplicaSet', 'Deployment', 'Kustomization', 'GitRepository']) {
		assert.ok(kinds.includes(kind), kind);
	}
});

test('a pod Helm installed goes through its release, and up from there', async () => {
	const { app } = await home('harbour');
	const cluster = new ClusterGraph(app);
	await cluster.load('monitoring');
	const pod = cluster
		.build('node', Infinity)
		.nodes.find((n) => n.kind === 'Pod' && n.name.startsWith('kestrel-'))!;
	const chain = chainAround(cluster.build('node', Infinity, pod.id), pod.id);
	const names = chain.nodes.map((n) => `${n.kind}/${n.name}`);
	for (const name of [
		'HelmRelease/kestrel',
		'HelmRepository/kestrel',
		'Kustomization/platform',
		'Kustomization/flux-system',
		'GitRepository/fleet'
	]) {
		assert.ok(names.includes(name), name);
	}
});

test('somebody confined to a namespace gets what is in it, and is told so', async () => {
	const { app } = await home('harbour');
	const list = app.transport.list.bind(app.transport);
	app.transport.list = (gvr, opts, signal) =>
		opts?.namespace ? list(gvr, opts, signal) : Promise.reject(new Error('forbidden'));

	const pod = new ClusterGraph(app);
	await pod.load('payments');
	assert.ok(pod.build('node', Infinity).nodes.some((n) => n.kind === 'Pod'));
	assert.ok(pod.confined.includes('Kustomization'));

	const release = new ClusterGraph(app);
	await release.load(undefined, 'monitoring');
	assert.ok(release.build('node', Infinity).nodes.some((n) => n.kind === 'Deployment'));
	assert.ok(release.confined.includes('Deployment'));
});

test('a visitor is told which types the graph could not read', async () => {
	const { app } = await home('harbour-visitor');
	const cluster = new ClusterGraph(app);
	await cluster.load('payments');
	assert.equal(cluster.status, 'ready');
	assert.ok(cluster.skipped.includes('Secret'));
	const missing = cluster.build('node', Infinity).nodes.filter((n) => n.missing);
	assert.ok(!missing.some((n) => n.kind === 'Secret'), 'unread is not missing');
});
