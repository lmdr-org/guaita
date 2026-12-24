import assert from 'node:assert/strict';
import { test } from 'node:test';
import { healthOf } from './health.ts';
import type { KubeObject } from './types.ts';

const pending = (ageSeconds: number, status: object = {}): KubeObject => ({
	kind: 'Pod',
	metadata: {
		name: 'p',
		creationTimestamp: new Date(Date.now() - ageSeconds * 1000).toISOString()
	},
	status: { phase: 'Pending', ...status }
});

test('a pod that has just been created is on its way, not in trouble', () => {
	const health = healthOf(
		pending(5, {
			containerStatuses: [{ name: 'c', state: { waiting: { reason: 'ContainerCreating' } } }]
		})
	);
	assert.deepEqual(health, { tone: 'progressing', label: 'ContainerCreating' });
});

test('still pending after a few minutes is an alert', () => {
	assert.equal(healthOf(pending(300)).tone, 'warn');
});

test('unschedulable is an alert from the first second, with the scheduler’s words', () => {
	const health = healthOf(
		pending(1, {
			conditions: [
				{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message: '0/3 nodes' }
			]
		})
	);
	assert.deepEqual(health, { tone: 'warn', label: 'Pending', detail: '0/3 nodes' });
});

test('an image that cannot be pulled is an error at once', () => {
	const health = healthOf(
		pending(1, {
			containerStatuses: [{ name: 'c', state: { waiting: { reason: 'ErrImagePull' } } }]
		})
	);
	assert.equal(health.tone, 'error');
});
