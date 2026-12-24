import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:https';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { load } from 'js-yaml';
import { Agent, request } from 'undici';
import { impersonationFor } from '../../../server/identity.js';
import { resetClusterAccess } from './cluster';
import { PairingRefused } from './handset';
import { mobileKubeconfig, previewHandset } from './mobileconfig';
import { selfSigned } from './testing/tls';

/**
 * Pairing, from the signed-in user to a request sent by the phone.
 *
 * The apiserver here is a stand-in, but it keeps the two rules that broke
 * pairing on a real one: a client certificate wins over a token, and one group
 * the account may not impersonate refuses the whole request.
 */

const tls = selfSigned();
const client = selfSigned('guaita-server');
const skip = tls && client ? false : 'no openssl CLI to make a test certificate';

const HANDSET_TOKEN = 'handset-token';
const ACCOUNT = 'system:serviceaccount:guaita:guaita-mobile';

/** What the account's ClusterRole lists in `resourceNames`. */
let borrowable: { users: string[]; groups: string[] };
/** Groups bound to a role that lists pods. */
let readers: string[];
let tokenRequests: Array<{ spec: Record<string, unknown> }>;

function groupsOf(req: IncomingMessage): string[] {
	const out: string[] = [];
	for (let i = 0; i < req.rawHeaders.length; i += 2) {
		if (req.rawHeaders[i].toLowerCase() === 'impersonate-group') out.push(req.rawHeaders[i + 1]);
	}
	return out;
}

const server: Server | undefined =
	tls &&
	createServer({ ...tls, requestCert: true, rejectUnauthorized: false }, (req, res) => {
		let raw = '';
		req.on('data', (chunk) => (raw += chunk));
		req.on('end', () => {
			const reply = (status: number, body: unknown) => {
				res.writeHead(status, { 'content-type': 'application/json' });
				res.end(JSON.stringify(body));
			};
			const forbid = (message: string) =>
				reply(403, { kind: 'Status', reason: 'Forbidden', message, code: 403 });

			// Authentication, in the apiserver's order: the certificate first.
			const cert = (req.socket as TLSSocket).getPeerCertificate();
			const who = cert?.subject?.CN
				? 'system:admin'
				: req.headers.authorization === `Bearer ${HANDSET_TOKEN}`
					? ACCOUNT
					: undefined;
			if (!who) return reply(401, { message: 'Unauthorized', code: 401 });

			// Impersonation: every name or nothing.
			const asUser = req.headers['impersonate-user'] as string | undefined;
			const asGroups = groupsOf(req);
			if (asUser && who === ACCOUNT) {
				if (!borrowable.users.includes(asUser)) {
					return forbid(`users "${asUser}" is forbidden: User "${ACCOUNT}" cannot impersonate`);
				}
				const refused = asGroups.find((g) => !borrowable.groups.includes(g));
				if (refused) {
					return forbid(`groups "${refused}" is forbidden: User "${ACCOUNT}" cannot impersonate`);
				}
			}

			if (req.url?.endsWith('/serviceaccounts/guaita-mobile/token')) {
				if (who !== 'system:admin') return forbid('cannot create serviceaccounts/token');
				tokenRequests.push(JSON.parse(raw));
				return reply(201, { status: { token: HANDSET_TOKEN } });
			}

			if (req.url?.endsWith('/selfsubjectaccessreviews')) {
				const a = JSON.parse(raw).spec.resourceAttributes;
				const allowed =
					who === 'system:admin' && !asUser
						? true
						: a.verb === 'impersonate'
							? !asUser && borrowable[a.resource as 'users' | 'groups'].includes(a.name)
							: asGroups.some((g) => readers.includes(g));
				return reply(201, { status: { allowed } });
			}

			if (req.url === '/api/v1/pods') {
				return asGroups.some((g) => readers.includes(g))
					? reply(200, { kind: 'PodList', items: [] })
					: forbid('pods is forbidden');
			}
			reply(404, { message: 'not found' });
		});
	});

const alice = {
	username: 'alice',
	groups: ['admin', 'beta-testers', 'billing'],
	authenticated: true
};

let address = '';

before(async () => {
	if (!server) return;
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	address = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
	resetClusterAccess();
	server?.closeAllConnections();
	server?.close();
});

beforeEach(() => {
	if (skip) return;
	borrowable = { users: ['oidc:alice'], groups: ['oidc:admin'] };
	readers = ['oidc:admin'];
	tokenRequests = [];
	const b64 = (text: string) => Buffer.from(text).toString('base64');
	process.env.KUBECONFIG_BASE64 = b64(
		JSON.stringify({
			clusters: [
				{ name: 'c', cluster: { server: address, 'certificate-authority-data': b64(tls!.cert) } }
			],
			users: [
				{
					name: 'u',
					user: {
						'client-certificate-data': b64(client!.cert),
						'client-key-data': b64(client!.key)
					}
				}
			],
			contexts: [{ name: 'x', context: { cluster: 'c', user: 'u' } }],
			'current-context': 'x'
		})
	);
	process.env.IMPERSONATE_USERS = 'true';
	delete process.env.IMPERSONATE_GROUPS;
	delete process.env.PAIRING_TOKEN_TTL;
	resetClusterAccess();
});

/** Lists pods the way the phone does: the kubeconfig it was given, nothing else. */
async function listPodsWith(kubeconfig: string): Promise<{ status: number; message?: string }> {
	const cfg = load(kubeconfig) as {
		clusters: Array<{ cluster: Record<string, string> }>;
		users: Array<{ user: { token: string; as?: string; 'as-groups'?: string[] } }>;
	};
	const { cluster } = cfg.clusters[0];
	const { user } = cfg.users[0];
	const agent = new Agent({
		allowH2: false,
		connect: { ca: Buffer.from(cluster['certificate-authority-data'], 'base64') }
	});
	try {
		const res = await request(`${cluster.server}/api/v1/pods`, {
			headers: {
				authorization: `Bearer ${user.token}`,
				...(user.as ? { 'impersonate-user': user.as } : {}),
				...(user['as-groups'] ? { 'impersonate-group': user['as-groups'] } : {})
			},
			dispatcher: agent
		});
		const body = (await res.body.json()) as { message?: string };
		return { status: res.statusCode, message: body.message };
	} finally {
		await agent.close();
	}
}

test('a phone paired by someone with extra groups can read the cluster', { skip }, async () => {
	const { kubeconfig, handset } = await mobileKubeconfig(alice);
	assert.deepEqual(handset, {
		user: 'oidc:alice',
		groups: ['oidc:admin'],
		leftOut: ['oidc:beta-testers', 'oidc:billing'],
		readsPods: true
	});
	assert.deepEqual(await listPodsWith(kubeconfig), { status: 200, message: undefined });
});

test('the same phone carrying every group is refused: the bug this fixes', { skip }, async () => {
	const { kubeconfig } = await mobileKubeconfig(alice);
	const everyGroup = kubeconfig.replace(
		'- oidc:admin',
		alice.groups.map((g) => `- oidc:${g}`).join('\n        ')
	);
	const reply = await listPodsWith(everyGroup);
	assert.equal(reply.status, 403);
	assert.match(reply.message ?? '', /beta-testers.*cannot impersonate/);
});

test(
	'the account is asked with its own token, not with the server certificate',
	{ skip },
	async () => {
		// The stand-in answers "yes" to anything asked over the client certificate.
		// A group it may not borrow showing up here would mean the question was put
		// as the application itself.
		const handset = await previewHandset(alice);
		assert.ok(handset.leftOut.includes('oidc:billing'));
	}
);

test(
	'a user the account may not impersonate gets no credential, and the reason',
	{ skip },
	async () => {
		borrowable.users = ['oidc:bob'];
		await assert.rejects(previewHandset(alice), (e: Error) => {
			assert.ok(e instanceof PairingRefused);
			assert.match(e.message, /guaita\/guaita-mobile may not impersonate the user oidc:alice/);
			assert.match(e.message, /resourceNames/);
			return true;
		});
	}
);

test(
	'an identity no role is bound to is announced, not discovered on the phone',
	{ skip },
	async () => {
		readers = [];
		const handset = await previewHandset(alice);
		assert.equal(handset.readsPods, false);
	}
);

test(
	'the token is asked for the audience of the cluster, whatever its name',
	{ skip },
	async () => {
		await mobileKubeconfig(alice);
		assert.deepEqual(tokenRequests[0].spec, { expirationSeconds: 604800 });
	}
);

test('IMPERSONATE_GROUPS leaves the other groups out of every call', () => {
	const env = { IMPERSONATE_USERS: 'true', IMPERSONATE_GROUPS: 'admin, ops' };
	assert.deepEqual(impersonationFor(alice, env), [
		['Impersonate-User', 'oidc:alice'],
		['Impersonate-Group', 'oidc:admin']
	]);
	assert.equal(impersonationFor(alice, { IMPERSONATE_USERS: 'true' }).length, 4);
});
