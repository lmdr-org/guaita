import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';

/** The proxy route itself, in front of an apiserver that answers over HTTP. */

const PODS = JSON.stringify({
	kind: 'PodList',
	items: Array(400).fill({ metadata: { name: 'p' } })
});
let received: IncomingHttpHeaders = {};

const apiserver = createServer((req, res) => {
	received = req.headers;
	res.setHeader('content-type', 'application/json');
	if (req.url === '/api/v1/small') return void res.end('{"kind":"Status"}');
	if (req.url === '/api/v1/zipped') {
		res.setHeader('content-encoding', 'gzip');
		return void res.end(gzipSync(PODS));
	}
	res.end(PODS);
});
apiserver.listen(0, '127.0.0.1');
await once(apiserver, 'listening');
const { port } = apiserver.address() as AddressInfo;

const context = (name: string, server: string) => ({
	clusters: [{ name, cluster: { server } }],
	contexts: [{ name, context: { cluster: name, user: 'u' } }]
});
const [up, down] = [
	context('up', `http://127.0.0.1:${port}`),
	// Reserved for discard: nothing listens there.
	context('down', 'http://127.0.0.1:9')
];
process.env.KUBECONFIG_BASE64 = Buffer.from(
	JSON.stringify({
		clusters: [...up.clusters, ...down.clusters],
		contexts: [...up.contexts, ...down.contexts],
		users: [{ name: 'u', user: { token: 'invented' } }],
		'current-context': 'up'
	})
).toString('base64');

const { GET } = await import('../../routes/api/k8s/[...path]/+server');
after(() => apiserver.close());

async function ask(path: string, headers: Record<string, string> = {}): Promise<Response> {
	const url = new URL(`http://guaita.example/api/k8s/${path}`);
	const request = new Request(url, { headers });
	return GET({ params: { path }, request, url } as unknown as Parameters<typeof GET>[0]);
}
const bytes = async (res: Response) => Buffer.from(await res.arrayBuffer());
const GZIP = { 'accept-encoding': 'gzip, deflate, br' };

test('what the apiserver compressed reaches the browser as it is, and says so', async () => {
	const res = await ask('api/v1/zipped', GZIP);
	assert.equal(received['accept-encoding'], 'gzip');
	assert.equal(res.headers.get('content-encoding'), 'gzip');
	assert.equal(gunzipSync(await bytes(res)).toString(), PODS);
});

test('what it left alone is compressed on the way', async () => {
	const res = await ask('api/v1/pods', GZIP);
	assert.equal(res.headers.get('content-encoding'), 'gzip');
	assert.equal(res.headers.get('content-length'), null);
	const body = await bytes(res);
	assert.ok(body.length < PODS.length / 10);
	assert.equal(gunzipSync(body).toString(), PODS);
});

test('a client that takes no compression, or a small answer, gets it plain', async () => {
	const plain = await ask('api/v1/pods');
	assert.equal(received['accept-encoding'], undefined);
	assert.equal(plain.headers.get('content-encoding'), null);
	assert.equal((await bytes(plain)).toString(), PODS);
	assert.equal((await ask('api/v1/small', GZIP)).headers.get('content-encoding'), null);
});

test('an apiserver that does not answer is named, not an internal error', async () => {
	const res = await ask('api/v1/pods', { 'x-guaita-context': 'down' });
	assert.equal(res.status, 502);
	const status = (await res.json()) as { reason: string; message: string };
	assert.equal(status.reason, 'Unreachable');
	assert.match(status.message, /did not answer at 127\.0\.0\.1:9: .*ECONNREFUSED/);
});

test('a tab opened before the rename still reaches the cluster it names', async () => {
	const res = await ask('api/v1/pods', { 'x-kubeye-context': 'down' });
	assert.equal(res.status, 502);
	assert.equal(((await res.json()) as { reason: string }).reason, 'Unreachable');
});

test('without the identity it should carry, a request never leaves with the server’s rights', async () => {
	process.env.TRUST_AUTH_HEADERS = 'true';
	process.env.IMPERSONATE_USERS = 'true';
	received = {};
	try {
		await assert.rejects(ask('api/v1/pods'), { status: 401 });
		assert.deepEqual(received, {});
		const res = await ask('api/v1/pods', { 'x-authentik-username': 'ada' });
		assert.equal(res.status, 200);
		assert.equal(received['impersonate-user'], 'oidc:ada');
	} finally {
		delete process.env.TRUST_AUTH_HEADERS;
		delete process.env.IMPERSONATE_USERS;
	}
});
