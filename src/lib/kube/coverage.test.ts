import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coverageOf, isRefusal, readingOf, type ProbeOutcome } from './coverage.ts';

const read = (resource: string): ProbeOutcome => ({ resource, status: 'read' });
const refused = (resource: string): ProbeOutcome => ({
	resource,
	status: 'refused',
	message: `${resource} is forbidden`
});

test('a sweep the apiserver refused entirely is unread, never clear', () => {
	// Seen for real: the impersonated group had no binding, all fourteen probes
	// answered 403, and the home screen said "all clear".
	const coverage = coverageOf(['pods', 'nodes', 'deployments'].map(refused));
	assert.equal(coverage.read, 0);
	assert.deepEqual(coverage.refused, ['pods', 'nodes', 'deployments']);
	assert.equal(coverage.refusedMessage, 'pods is forbidden');
	assert.equal(readingOf(coverage), 'unread');
});

test('a sweep that found no swept kind at all is unread', () => {
	assert.equal(readingOf(coverageOf([])), 'unread');
});

test('some kinds refused leaves a partial reading', () => {
	const coverage = coverageOf([read('pods'), read('nodes'), refused('certificates')]);
	assert.equal(coverage.read, 2);
	assert.equal(coverage.total, 3);
	assert.equal(readingOf(coverage), 'partial');
});

test('a failure that is not a refusal is kept apart', () => {
	const coverage = coverageOf([
		read('pods'),
		{ resource: 'jobs', status: 'failed', message: 'timeout' }
	]);
	assert.deepEqual(coverage.failed, ['jobs']);
	assert.deepEqual(coverage.refused, []);
	assert.equal(coverage.failedMessage, 'timeout');
	assert.equal(readingOf(coverage), 'partial');
});

test('every kind read is complete', () => {
	assert.equal(readingOf(coverageOf([read('pods'), read('nodes')])), 'complete');
});

test('only 401 and 403 are refusals', () => {
	assert.equal(isRefusal(403), true);
	assert.equal(isRefusal(401), true);
	assert.equal(isRefusal(500), false);
	assert.equal(isRefusal(undefined), false);
});

test('a kind read up to a limit makes the verdict partial, and says how far', () => {
	const coverage = coverageOf([
		read('nodes'),
		{ resource: 'pods', status: 'truncated', read: 1000, left: 240 }
	]);
	assert.equal(coverage.read, 2);
	assert.deepEqual(coverage.truncated, ['1000 of 1240 pods']);
	assert.equal(readingOf(coverage), 'partial');
});
