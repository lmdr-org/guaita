import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDemoTransport } from '$lib/demo/transport';
import { chainAround, type Graph } from '$lib/kube/graph';
import { AppState } from '$lib/stores/app.svelte';
import { ClusterGraph } from '$lib/stores/graph.svelte';
import { place } from './place';

/** Every box somewhere, whichever way the screen is turned. */
function drawn(graph: Graph, what: string) {
	for (const direction of ['TB', 'LR'] as const) {
		const placed = place(graph, direction);
		for (const node of graph.nodes) {
			const box = placed.box(node.id);
			assert.ok(box && Number.isFinite(box.x) && Number.isFinite(box.y), `${what}: ${node.id}`);
		}
		for (const group of graph.groups) assert.ok(placed.box(group.id), `${what}: ${group.id}`);
	}
}

test('the graph of a whole cluster can be drawn, however it is grouped', async () => {
	// Grouped by namespace, this one is what dagre's own ranking throws on.
	const app = new AppState(
		createDemoTransport({ delay: 0, now: Date.parse('2026-03-02T09:12:20Z') })
	);
	await app.load();
	const cluster = new ClusterGraph(app);
	await cluster.load(undefined);
	for (const by of ['namespace', 'node', 'none'] as const) drawn(cluster.build(by, 400), by);

	const failing = cluster
		.build('node', Infinity)
		.nodes.filter((n) => n.health.tone === 'error' || n.kind === 'Kustomization');
	for (const { id } of failing) drawn(chainAround(cluster.build('node', Infinity, id), id), id);
});
