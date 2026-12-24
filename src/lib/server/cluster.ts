import { env } from '$env/dynamic/private';
import { Agent, type Dispatcher } from 'undici';
import { apiserverAgentOptions } from './agent';
import {
	clusterCredentials,
	kubeconfigContexts,
	resetClusterCredentials,
	UnknownContext
} from '../../../server/kubeconfig.js';

/**
 * Server-side cluster access.
 *
 * The browser cannot reach the apiserver: CORS, a private CA, and above all no
 * credential we would be willing to hand it. Everything therefore goes through
 * here, which is the one place a cluster credential is used.
 *
 * The credentials themselves are parsed in `server/kubeconfig.js`, because the
 * WebSocket wrapper needs the same ones and runs outside SvelteKit.
 */

export type ClusterAccess = {
	/** Apiserver root, without a trailing slash. */
	server: string;
	dispatcher: Dispatcher;
	/**
	 * The same apiserver, without the server's client certificate.
	 *
	 * For the calls made with somebody else's token. TLS authentication comes
	 * first: over `dispatcher`, a request carrying a phone's token would be
	 * evaluated as the application itself, and every question about what the
	 * phone may do would be answered "yes".
	 */
	tokenDispatcher: Dispatcher;
	baseHeaders: Record<string, string>;
};

export type KubeContextInfo = {
	name: string;
	cluster: string;
	user?: string;
	namespace?: string;
	server?: string;
};

/**
 * One entry per context.
 *
 * An Agent is not a cheap object: it owns a connection pool and a TLS
 * configuration, and discarding it on a cluster switch would mean a fresh
 * handshake on the way back. Someone comparing two clusters switches back and
 * forth constantly, so both stay warm.
 *
 * Unbounded on purpose — the keys come from the kubeconfig, never from the
 * request. An unknown name is refused before it reaches this map.
 */
const cache = new Map<string, ClusterAccess>();

/** Contexts this server will serve, and the one used when none is named. */
export function clusterContexts(): { contexts: KubeContextInfo[]; current?: string } {
	// `env` and not `process.env`: in dev only SvelteKit sees the `.env` file.
	return kubeconfigContexts(env);
}

/**
 * @param context name of the context to reach; the configured default if absent
 * @throws UnknownContext when the name is not one this server serves
 */
export function clusterAccess(context?: string): ClusterAccess {
	const credentials = clusterCredentials(env, context);

	// Keyed on the resolved context, not on the argument: `undefined` and the
	// explicit name of the default context are the same cluster, and caching
	// them apart would build the Agent twice.
	const key = context ?? clusterContexts().current ?? '';
	const hit = cache.get(key);
	if (hit) return hit;

	const access: ClusterAccess = {
		server: credentials.server,
		baseHeaders: credentials.headers,
		// HTTP/1.1 only, and long-lived bodies: the reasons are in agent.ts.
		dispatcher: new Agent(apiserverAgentOptions(credentials)),
		tokenDispatcher: new Agent(
			apiserverAgentOptions({
				ca: credentials.ca,
				rejectUnauthorized: credentials.rejectUnauthorized
			})
		)
	};

	cache.set(key, access);
	return access;
}

export { UnknownContext };

/** Resets the cache — useful for tests and hot reloading. */
export function resetClusterAccess(): void {
	cache.clear();
	resetClusterCredentials();
}
