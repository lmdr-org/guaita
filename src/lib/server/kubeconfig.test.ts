import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { clusterCredentials, resetClusterCredentials } from '../../../server/kubeconfig.js';

test('a mounted token that was renewed is the one that gets sent', () => {
	const folder = mkdtempSync(join(tmpdir(), 'guaita-'));
	const tokenFile = join(folder, 'token');
	const kubeconfig = join(folder, 'kubeconfig');
	writeFileSync(tokenFile, 'first\n');
	writeFileSync(
		kubeconfig,
		JSON.stringify({
			clusters: [{ name: 'c', cluster: { server: 'https://apiserver.example:6443' } }],
			users: [{ name: 'u', user: { tokenFile } }],
			contexts: [{ name: 'here', context: { cluster: 'c', user: 'u' } }],
			'current-context': 'here'
		})
	);
	mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
	resetClusterCredentials();
	try {
		const { headers } = clusterCredentials({ KUBECONFIG: kubeconfig });
		const sent = () => ({ ...headers }).authorization;
		assert.equal(sent(), 'Bearer first');

		writeFileSync(tokenFile, 'second\n');
		mock.timers.tick(61_000);
		assert.equal(sent(), 'Bearer second');

		// The kubelet replaces the file: a read may land in between.
		rmSync(tokenFile);
		mock.timers.tick(61_000);
		assert.equal(sent(), 'Bearer second');
	} finally {
		resetClusterCredentials();
		mock.timers.reset();
		rmSync(folder, { recursive: true });
	}
});
