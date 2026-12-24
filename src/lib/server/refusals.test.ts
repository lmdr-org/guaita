import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reportRefusal, resetReportedRefusals } from './refusals.ts';

const asAda: Array<[string, string]> = [
	['Impersonate-User', 'oidc:ada'],
	['Impersonate-Group', 'oidc:admin']
];

test('a refusal names the user and groups the apiserver evaluated', () => {
	resetReportedRefusals();
	const lines: string[] = [];
	reportRefusal(403, 'GET', 'api/v1/pods', asAda, (l) => lines.push(l));
	assert.equal(lines.length, 1);
	assert.match(lines[0], /403 to GET \/api\/v1\/pods as oidc:ada \(groups oidc:admin\)/);
});

test('an identity is logged once, not on every probe', () => {
	resetReportedRefusals();
	const lines: string[] = [];
	for (let i = 0; i < 5; i++)
		reportRefusal(403, 'GET', `api/v1/x${i}`, asAda, (l) => lines.push(l));
	reportRefusal(403, 'GET', 'api/v1/pods', [['Impersonate-User', 'oidc:other']], (l) =>
		lines.push(l)
	);
	assert.equal(lines.length, 2);
	assert.match(lines[1], /as oidc:other \(no group\)/);
});

test('success and other errors are not logged', () => {
	resetReportedRefusals();
	const lines: string[] = [];
	for (const status of [200, 404, 409, 500]) {
		reportRefusal(status, 'GET', 'api/v1/pods', asAda, (l) => lines.push(l));
	}
	assert.deepEqual(lines, []);
});

test('without impersonation the kubeconfig user is named', () => {
	resetReportedRefusals();
	const lines: string[] = [];
	reportRefusal(401, 'GET', 'api', [], (l) => lines.push(l));
	assert.match(lines[0], /as the kubeconfig user/);
});
