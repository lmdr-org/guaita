import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoverWith, resolveResource } from './discovery';

const VERBS = ['get', 'list', 'watch'];

/** Both ways an apiserver has of saying the same two groups. */
const AGGREGATED: Record<string, unknown> = {
	api: {
		kind: 'APIGroupDiscoveryList',
		items: [
			{
				metadata: {},
				versions: [
					{
						version: 'v1',
						resources: [
							{
								resource: 'pods',
								responseKind: { group: '', version: 'v1', kind: 'Pod' },
								scope: 'Namespaced',
								singularResource: 'pod',
								verbs: VERBS,
								shortNames: ['po'],
								categories: ['all'],
								subresources: [{ subresource: 'log' }]
							},
							{ resource: 'bindings', scope: 'Namespaced', verbs: ['create'] }
						]
					}
				]
			}
		]
	},
	apis: {
		kind: 'APIGroupDiscoveryList',
		items: [
			{
				metadata: { name: 'ferries.example' },
				versions: ['v1', 'v1beta1'].map((version) => ({
					version,
					resources: [
						{
							resource: 'crossings',
							responseKind: { kind: 'Crossing' },
							scope: 'Cluster',
							singularResource: 'crossing',
							verbs: VERBS
						}
					]
				}))
			}
		]
	}
};

const crossing = {
	name: 'crossings',
	singularName: 'crossing',
	namespaced: false,
	kind: 'Crossing',
	verbs: VERBS
};
const LEGACY: Record<string, unknown> = {
	api: { kind: 'APIVersions', versions: ['v1'] },
	apis: {
		kind: 'APIGroupList',
		groups: [
			{ name: 'ferries.example', preferredVersion: { groupVersion: 'ferries.example/v1' } },
			{ name: 'dead.example', preferredVersion: { groupVersion: 'dead.example/v1' } }
		]
	},
	'api/v1': {
		resources: [
			{
				name: 'pods',
				singularName: 'pod',
				namespaced: true,
				kind: 'Pod',
				verbs: VERBS,
				shortNames: ['po'],
				categories: ['all']
			},
			{ name: 'pods/log', namespaced: true, kind: 'Pod', verbs: ['get'] },
			{ name: 'bindings', namespaced: true, kind: 'Binding', verbs: ['create'] }
		]
	},
	'apis/ferries.example/v1': { resources: [crossing] }
};

function answering(answers: Record<string, unknown>) {
	const asked: string[] = [];
	return {
		asked,
		getJson: async (path: string) => {
			asked.push(path);
			if (!(path in answers)) throw new Error(`503 ${path}`);
			return answers[path];
		}
	};
}

test('two requests are enough, and give the same index as one per group', async () => {
	const modern = answering(AGGREGATED);
	const older = answering(LEGACY);
	const [a, b] = [await discoverWith(modern.getJson), await discoverWith(older.getJson)];
	assert.deepEqual(modern.asked, ['api', 'apis']);
	assert.deepEqual(a.all, b.all);
	assert.deepEqual(
		a.all.map((r) => `${r.group}/${r.version}/${r.resource}`),
		['ferries.example/v1/crossings', '/v1/pods']
	);
	assert.equal(resolveResource(a, 'po')?.kind, 'Pod');
});

test('one dead group costs its own kinds and no other', async () => {
	const index = await discoverWith(answering(LEGACY).getJson);
	assert.equal(index.all.length, 2);
});

test('a cluster that does not answer is an error, never an empty index', async () => {
	await assert.rejects(discoverWith(answering({}).getJson), /503/);
	const half = { api: LEGACY.api, apis: { groups: [] } };
	await assert.rejects(discoverWith(answering(half).getJson), /503 api\/v1/);
});
