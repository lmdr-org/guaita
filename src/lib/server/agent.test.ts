import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSecureServer } from 'node:http2';
import { Agent, request } from 'undici';
import { apiserverAgentOptions } from './agent.ts';
import { selfSigned } from './testing/tls.ts';

test('the apiserver agent never negotiates HTTP/2', () => {
	assert.equal(apiserverAgentOptions({}).allowH2, false);
});

const tls = selfSigned();

test(
	'each impersonated group reaches a TLS server that offers h2 as its own header',
	{ skip: tls ? false : 'no openssl CLI to make a test certificate' },
	async () => {
		// The apiserver offers h2 by ALPN. Over h2, undici joined the groups into
		// `Impersonate-Group: oidc:ops, oidc:audit`: one group nobody
		// binds, and every call refused.
		const server = createSecureServer({ ...tls!, allowHTTP1: true }, (req, res) => {
			const groups: string[] = [];
			for (let i = 0; i < req.rawHeaders.length; i += 2) {
				if (req.rawHeaders[i].toLowerCase() === 'impersonate-group')
					groups.push(req.rawHeaders[i + 1]);
			}
			res.end(JSON.stringify({ httpVersion: req.httpVersion, groups }));
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const { port } = server.address() as { port: number };
		const dispatcher = new Agent(apiserverAgentOptions({ ca: tls!.cert }));
		try {
			const res = await request(`https://127.0.0.1:${port}/api/v1/pods`, {
				dispatcher,
				headers: {
					'impersonate-user': 'oidc:ada',
					'impersonate-group': ['oidc:ops', 'oidc:audit', 'oidc:on-call']
				}
			});
			const seen = (await res.body.json()) as { httpVersion: string; groups: string[] };
			assert.equal(seen.httpVersion, '1.1');
			assert.deepEqual(seen.groups, ['oidc:ops', 'oidc:audit', 'oidc:on-call']);
		} finally {
			await dispatcher.close();
			server.close();
		}
	}
);
