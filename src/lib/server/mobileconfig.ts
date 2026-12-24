import { dump } from 'js-yaml';
import { request as undiciRequest } from 'undici';
import { env } from '$env/dynamic/private';
import { clusterAccess } from './cluster';
import { handsetIdentity, type CallAsHandset, type HandsetIdentity } from './handset';
import { clusterCredentials } from '../../../server/kubeconfig.js';
import { impersonationHeaders, type Identity } from './identity';

/**
 * The kubeconfig a paired handset receives.
 *
 * Not a copy of the server's own credential: putting that one on a phone would
 * mean every lost handset is a cluster compromise, with nothing to revoke short
 * of rotating the credential of the whole application.
 *
 * Instead: a short-lived token for a dedicated ServiceAccount, plus an `as:`
 * directive naming the user. The apiserver then evaluates the *user's* RBAC,
 * so the phone can do what its owner can do in the web app and no more, their
 * name lands in the audit trail, and the token expires on its own.
 *
 * The prerequisite lives in the cluster, not here: that ServiceAccount must be
 * allowed to impersonate — and must be restricted with `resourceNames` to the
 * names it may impersonate. Without that restriction, whoever holds one of
 * these tokens can name anyone in `as:`. Which of the user's groups made it past
 * that restriction is settled in `handset.ts`.
 */

const DEFAULT_TTL_SECONDS = 60 * 60 * 24 * 7;

/** The shortest token the apiserver issues, for one that is only asked about. */
const PROBE_TTL_SECONDS = 600;

type TokenResponse = { status?: { token?: string; expirationTimestamp?: string } };

const accountNamespace = () => env.PAIRING_NAMESPACE || 'guaita';
const accountName = () => env.PAIRING_SERVICE_ACCOUNT || 'guaita-mobile';

/** Mints a bound token through the TokenRequest subresource. */
async function requestToken(seconds: number): Promise<string> {
	const { server, dispatcher, baseHeaders } = clusterAccess();
	const [namespace, account] = [accountNamespace(), accountName()];

	// `undici.request` and not `fetch`, for the same reason as the proxy: the
	// global fetch will not carry a dispatcher, so the cluster CA and the client
	// certificate never reach the connection and it simply fails to open.
	const res = await undiciRequest(
		`${server}/api/v1/namespaces/${namespace}/serviceaccounts/${account}/token`,
		{
			method: 'POST',
			headers: { ...baseHeaders, 'content-type': 'application/json' },
			// No `audiences`: the apiserver then uses its own, whatever they are
			// called on this distribution. Naming one that it does not know gives a
			// token nothing accepts.
			body: JSON.stringify({
				apiVersion: 'authentication.k8s.io/v1',
				kind: 'TokenRequest',
				spec: { expirationSeconds: seconds }
			}),
			dispatcher
		}
	);

	if (res.statusCode >= 400) {
		const detail = await res.body.text().catch(() => '');
		throw new Error(
			`Cannot issue a token for ${namespace}/${account} (${res.statusCode}). ${detail.slice(0, 200)}`
		);
	}

	const body = (await res.body.json()) as TokenResponse;
	const token = body.status?.token;
	if (!token) throw new Error('The apiserver returned no token');
	return token;
}

/** Calls the apiserver with the handset's token, and nothing of the server's. */
function asHandset(token: string): CallAsHandset {
	return async (path, body, as) => {
		const { server, tokenDispatcher } = clusterAccess();
		const headers: Record<string, string | string[]> = {
			authorization: `Bearer ${token}`,
			accept: 'application/json',
			'content-type': 'application/json',
			'user-agent': 'guaita'
		};
		if (as) {
			headers['impersonate-user'] = as.user;
			if (as.groups.length) headers['impersonate-group'] = as.groups;
		}
		const res = await undiciRequest(`${server}/${path}`, {
			method: 'POST',
			headers,
			body: JSON.stringify(body),
			dispatcher: tokenDispatcher
		});
		return { status: res.statusCode, body: await res.body.json().catch(() => null) };
	};
}

async function identityOf(identity: Identity, token: string): Promise<HandsetIdentity> {
	const impersonation = impersonationHeaders(identity);
	const user = impersonation.find(([name]) => name === 'Impersonate-User')?.[1];
	return handsetIdentity(
		user === undefined
			? undefined
			: {
					user,
					groups: impersonation.filter(([n]) => n === 'Impersonate-Group').map(([, v]) => v)
				},
		`The ServiceAccount ${accountNamespace()}/${accountName()}`,
		asHandset(token)
	);
}

/**
 * Who a phone paired now would be.
 *
 * Asked when the code is generated: whoever sits in front of the web app is the
 * one who can fix the cluster, and the phone is a poor place to learn about RBAC.
 */
export async function previewHandset(identity: Identity): Promise<HandsetIdentity> {
	return identityOf(identity, await requestToken(PROBE_TTL_SECONDS));
}

export async function mobileKubeconfig(
	identity: Identity
): Promise<{ kubeconfig: string; handset: HandsetIdentity }> {
	const token = await requestToken(Number(env.PAIRING_TOKEN_TTL || DEFAULT_TTL_SECONDS));
	const handset = await identityOf(identity, token);
	const credentials = clusterCredentials(env);

	// The address the handset should dial, which is rarely the one this pod
	// uses: in-cluster that is a Service IP no phone can route to.
	const cluster: Record<string, unknown> = {
		server: env.PAIRING_APISERVER || credentials.server
	};
	if (credentials.ca) {
		cluster['certificate-authority-data'] = Buffer.from(credentials.ca).toString('base64');
	} else if (!credentials.rejectUnauthorized) {
		cluster['insecure-skip-tls-verify'] = true;
	}

	// `as` and `as-groups` are the kubeconfig spelling of the `Impersonate-*`
	// headers the web proxy sends.
	const user: Record<string, unknown> = { token };
	if (handset.user) user.as = handset.user;
	if (handset.groups.length) user['as-groups'] = handset.groups;

	const name = identity.username || 'guaita';
	const kubeconfig = dump({
		apiVersion: 'v1',
		kind: 'Config',
		clusters: [{ name: 'guaita', cluster }],
		users: [{ name, user }],
		contexts: [{ name: 'guaita', context: { cluster: 'guaita', user: name } }],
		'current-context': 'guaita'
	});
	return { kubeconfig, handset };
}
