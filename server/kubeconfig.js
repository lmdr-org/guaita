import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';

/**
 * Cluster credentials, read once from the environment.
 *
 * Plain JavaScript and outside `src/` on purpose: this is the one piece both
 * the SvelteKit server and the WebSocket wrapper need, and the wrapper runs
 * before SvelteKit exists — it cannot resolve `$lib` or `$env`. Keeping a
 * single implementation matters more than the tidier import path, because two
 * copies of credential parsing is how one of them ends up subtly different.
 *
 * The environment is passed in rather than read from `process.env` directly:
 * under Vite, `.env` files are loaded into SvelteKit's `$env/dynamic/private`
 * and never reach `process.env`, so a module that reads the latter works in
 * production and silently finds nothing in `pnpm dev`.
 *
 * Three sources, in this order:
 *   1. KUBECONFIG_BASE64  — a full kubeconfig, encoded. The deployment mode.
 *   2. KUBECONFIG         — path to a kubeconfig on disk, for `pnpm dev`.
 *   3. in-cluster         — mounted ServiceAccount, for a deployment that has
 *      its own account rather than a borrowed kubeconfig.
 *
 * A kubeconfig usually declares several contexts, and this module exposes all
 * of them rather than only `current-context`: switching cluster is a request
 * parameter, not a redeployment. Two environment variables bound that:
 *
 *   KUBE_CONTEXT   the one to use when a request names none. Defaults to the
 *                  kubeconfig's own `current-context`.
 *   KUBE_CONTEXTS  comma-separated allowlist. Unset means every context in the
 *                  kubeconfig is offered.
 *
 * The allowlist is applied here, where credentials are built, and not in the
 * route that lists them. Filtering only the listing would be decorative: the
 * context travels in from the client, so the check has to sit on the path that
 * turns a name into a credential.
 */

/**
 * @typedef {object} ClusterCredentials
 * @property {string} server              apiserver root, no trailing slash
 * @property {string} [ca]                PEM
 * @property {string} [cert]              PEM, client certificate
 * @property {string} [key]               PEM, client key
 * @property {boolean} rejectUnauthorized
 * @property {Record<string, string>} headers  Authorization, when it is a token.
 *   Read it when it is used and do not keep a copy: it may come from a file
 *   that is rewritten every hour.
 */

/**
 * @typedef {object} KubeContextInfo
 * @property {string} name
 * @property {string} cluster    the `clusters[]` entry this context points at
 * @property {string} [user]
 * @property {string} [namespace]
 * @property {string} [server]   address it dials, so the UI can show it
 */

/**
 * Raised when a request names a context this server will not serve — absent
 * from the kubeconfig, or excluded by KUBE_CONTEXTS. Distinct from a parse
 * failure so the route can answer 400 rather than 503.
 */
export class UnknownContext extends Error {
	/** @param {string} name */
	constructor(name) {
		super(`Unknown or forbidden context: ${name}`);
		this.name = 'UnknownContext';
	}
}

/** @param {string} b64 */
const decode = (b64) => Buffer.from(b64, 'base64').toString('utf8');

/** How long a token read from a file is used before the file is read again. */
const TOKEN_REREAD_MS = 60_000;

/**
 * An `authorization` header whose token lives in a file.
 *
 * A mounted ServiceAccount token expires within the hour, and the kubelet
 * writes its successor over it. Read once at startup, it works all morning and
 * then every call answers 401 until somebody restarts the pod. A getter rather
 * than a value, so that whoever spreads these headers gets the current one.
 *
 * @param {string} path
 * @returns {Record<string, string>}
 */
export function bearerFromFile(path) {
	let token = readFileSync(path, 'utf8').trim();
	let readAt = Date.now();
	return {
		get authorization() {
			if (Date.now() - readAt >= TOKEN_REREAD_MS) {
				try {
					token = readFileSync(path, 'utf8').trim() || token;
				} catch {
					// Caught mid-rotation: the token in hand is still valid.
				}
				readAt = Date.now();
			}
			return `Bearer ${token}`;
		}
	};
}

/** @param {unknown} value */
const trimSlashes = (value) => String(value).replace(/\/+$/, '');

/**
 * @param {any} cfg
 * @param {string} name
 * @returns {KubeContextInfo | undefined}
 */
function describeContext(cfg, name) {
	const context = cfg.contexts?.find((/** @type {any} */ c) => c.name === name)?.context;
	if (!context) return undefined;

	const cluster = cfg.clusters?.find((/** @type {any} */ c) => c.name === context.cluster)?.cluster;

	return {
		name,
		cluster: context.cluster ?? '',
		user: context.user ?? undefined,
		namespace: context.namespace ?? undefined,
		server: cluster?.server ? trimSlashes(cluster.server) : undefined
	};
}

/**
 * @param {any} cfg
 * @param {string} contextName
 * @returns {ClusterCredentials}
 */
function credentialsFor(cfg, contextName) {
	const context = cfg.contexts?.find((/** @type {any} */ c) => c.name === contextName)?.context;
	if (!context) throw new UnknownContext(contextName);

	const cluster = cfg.clusters?.find((/** @type {any} */ c) => c.name === context.cluster)?.cluster;
	const user = cfg.users?.find((/** @type {any} */ u) => u.name === context.user)?.user;
	if (!cluster) throw new Error(`Kubeconfig cluster not found: ${context.cluster}`);

	const ca = cluster['certificate-authority-data']
		? decode(cluster['certificate-authority-data'])
		: cluster['certificate-authority']
			? readFileSync(cluster['certificate-authority'], 'utf8')
			: undefined;

	const cert = user?.['client-certificate-data']
		? decode(user['client-certificate-data'])
		: user?.['client-certificate']
			? readFileSync(user['client-certificate'], 'utf8')
			: undefined;

	const key = user?.['client-key-data']
		? decode(user['client-key-data'])
		: user?.['client-key']
			? readFileSync(user['client-key'], 'utf8')
			: undefined;

	/** @type {Record<string, string>} */
	let headers = {};
	if (user?.token) headers.authorization = `Bearer ${user.token}`;
	else if (user?.tokenFile) headers = bearerFromFile(user.tokenFile);
	else if (user?.username && user?.password) {
		headers.authorization = `Basic ${Buffer.from(`${user.username}:${user.password}`).toString('base64')}`;
	}

	return {
		server: trimSlashes(cluster.server),
		ca,
		cert,
		key,
		rejectUnauthorized: !cluster['insecure-skip-tls-verify'],
		headers
	};
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {ClusterCredentials}
 */
function inCluster(env) {
	const host = env.KUBERNETES_SERVICE_HOST;
	const port = env.KUBERNETES_SERVICE_PORT_HTTPS ?? '443';
	if (!host) {
		throw new Error(
			'No cluster credential: neither KUBECONFIG_BASE64, nor KUBECONFIG, nor a mounted ServiceAccount'
		);
	}

	const root = '/var/run/secrets/kubernetes.io/serviceaccount';
	return {
		server: `https://${host}:${port}`,
		ca: readFileSync(`${root}/ca.crt`, 'utf8'),
		rejectUnauthorized: true,
		headers: bearerFromFile(`${root}/token`)
	};
}

/**
 * @typedef {object} Catalog
 * @property {any} [cfg]                 parsed kubeconfig, absent in-cluster
 * @property {KubeContextInfo[]} contexts
 * @property {string} [current]
 */

/** @type {Catalog | undefined} */
let catalog;

/** @type {Map<string, ClusterCredentials>} */
const credentials = new Map();

/**
 * @param {Record<string, string | undefined>} env
 * @returns {Catalog}
 */
function loadCatalog(env) {
	if (catalog) return catalog;

	const raw = env.KUBECONFIG_BASE64
		? decode(env.KUBECONFIG_BASE64)
		: env.KUBECONFIG
			? readFileSync(env.KUBECONFIG, 'utf8')
			: undefined;

	// In-cluster: one ServiceAccount, one apiserver, nothing to choose between.
	// Reported as an empty list rather than as a single synthetic context, so
	// the interface hides the pickers instead of showing one that does nothing.
	if (raw === undefined) {
		catalog = { contexts: [], current: undefined };
		return catalog;
	}

	const cfg = /** @type {any} */ (load(raw));

	const allowed = env.KUBE_CONTEXTS?.split(',')
		.map((name) => name.trim())
		.filter(Boolean);

	const contexts = (cfg.contexts ?? [])
		.map((/** @type {any} */ named) => named.name)
		.filter((/** @type {string} */ name) => !allowed || allowed.includes(name))
		.map((/** @type {string} */ name) => describeContext(cfg, name))
		.filter(Boolean);

	if (!contexts.length) {
		throw new Error(
			allowed
				? `KUBE_CONTEXTS matches no context in the kubeconfig: ${allowed.join(', ')}`
				: 'This kubeconfig declares no context'
		);
	}

	// The configured default has to survive the allowlist, or the very first
	// request would be refused by a check meant to narrow the choice, not to
	// remove it.
	const preferred = env.KUBE_CONTEXT || cfg['current-context'];
	const current = contexts.some((/** @type {KubeContextInfo} */ c) => c.name === preferred)
		? preferred
		: contexts[0].name;

	catalog = { cfg, contexts, current };
	return catalog;
}

/**
 * The contexts this server is willing to serve, and the one it uses by default.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ contexts: KubeContextInfo[], current?: string }}
 */
export function kubeconfigContexts(env = process.env) {
	const { contexts, current } = loadCatalog(env);
	return { contexts, current };
}

/**
 * Credentials for one context, cached per context.
 *
 * Cached because building them re-reads and re-decodes certificates, and the
 * undici Agent built on top of them in `cluster.ts` re-does a TLS handshake on
 * every construction. Keyed by context name so switching cluster and switching
 * back does not rebuild either.
 *
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [context] defaults to KUBE_CONTEXT, then `current-context`
 * @returns {ClusterCredentials}
 */
export function clusterCredentials(env = process.env, context) {
	const { cfg, contexts, current } = loadCatalog(env);

	// In-cluster: the context argument is meaningless, and a client asking for
	// one is asking for something this deployment does not have.
	if (!cfg) {
		if (context) throw new UnknownContext(context);
		const hit = credentials.get('');
		if (hit) return hit;
		const built = inCluster(env);
		credentials.set('', built);
		return built;
	}

	const name = context || current;
	if (!name || !contexts.some((c) => c.name === name)) {
		throw new UnknownContext(context ?? '(none)');
	}

	const hit = credentials.get(name);
	if (hit) return hit;

	const built = credentialsFor(cfg, name);
	credentials.set(name, built);
	return built;
}

/** Resets the cache — useful for tests and hot reloading. */
export function resetClusterCredentials() {
	catalog = undefined;
	credentials.clear();
}
