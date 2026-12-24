import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GraphEdge } from '$lib/kube/graph';
import { GraphFocus } from './focus.svelte';

const edge = (source: string, target: string) =>
	({ id: `${source}>${target}`, source, target }) as GraphEdge;

test('a tapped box lights its way up to the top, and one step down', () => {
	const focus = new GraphFocus();
	focus.setEdges([
		edge('repository', 'kustomization'),
		edge('kustomization', 'deployment'),
		edge('kustomization', 'other'),
		edge('deployment', 'pod'),
		edge('pod', 'secret'),
		edge('external', 'secret')
	]);
	const boxes = ['repository', 'kustomization', 'deployment', 'pod', 'secret', 'other', 'external'];
	const lit = () => boxes.filter((id) => focus.nodeLit(id));

	assert.deepEqual(lit(), boxes, 'nothing is dimmed until something is asked');

	focus.pinned = 'pod';
	assert.deepEqual(lit(), ['repository', 'kustomization', 'deployment', 'pod', 'secret']);
	assert.ok(focus.edgeLit('repository>kustomization'));
	assert.ok(!focus.edgeLit('kustomization>other'));

	focus.hovered = 'other';
	assert.deepEqual(lit(), ['repository', 'kustomization', 'other']);
});
