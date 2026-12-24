import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identityFromHeaders, impersonationFor } from '../../../server/identity.js';

const from = (headers: Record<string, string>, env: Record<string, string>) =>
	identityFromHeaders((name) => headers[name], { TRUST_AUTH_HEADERS: 'true', ...env });

test('each sign-in proxy is read by the names it uses', () => {
	for (const [proxy, headers] of [
		['', { 'x-authentik-username': 'ada', 'x-authentik-groups': 'ops|dev' }],
		['authentik', { 'x-authentik-username': 'ada', 'x-authentik-groups': 'ops|dev' }],
		['oauth2-proxy', { 'x-auth-request-user': 'ada', 'x-auth-request-groups': 'ops,dev' }],
		['authelia', { 'remote-user': 'ada', 'remote-groups': 'ops,dev' }]
	] as const) {
		const identity = from(headers, { AUTH_PROXY: proxy });
		assert.equal(identity.username, 'ada', proxy);
		assert.deepEqual(identity.groups, ['ops', 'dev'], proxy);
	}
});

test('another proxy is told by its header names, and a misspelt one is refused', () => {
	const env = { AUTH_HEADER_USER: 'x-user', AUTH_HEADER_GROUPS: 'x-roles' };
	const identity = from({ 'x-user': 'ada', 'x-roles': 'ops' }, env);
	assert.deepEqual([identity.username, identity.groups], ['ada', ['ops']]);
	assert.throws(() => from({}, { AUTH_PROXY: 'oauth2proxy' }), /not one of authentik, oauth2/);
});

test('the headers of a proxy that is not the one declared give no identity', () => {
	const forged = { 'x-authentik-username': 'admin', 'x-authentik-groups': 'admin' };
	assert.equal(from(forged, { AUTH_PROXY: 'authelia' }).authenticated, false);
	assert.equal(from(forged, { TRUST_AUTH_HEADERS: 'false' }).authenticated, false);
});

test('no identity, no impersonation headers', () => {
	assert.deepEqual(impersonationFor(from({}, {}), { IMPERSONATE_USERS: 'true' }), []);
});
