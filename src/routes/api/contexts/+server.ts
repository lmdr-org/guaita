import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { clusterContexts } from '$lib/server/cluster';

/**
 * Clusters and contexts this server is willing to serve.
 *
 * Read from the mounted kubeconfig, narrowed by KUBE_CONTEXTS when it is set.
 * It carries no credential and no apiserver address the caller could not
 * already infer — `server` is here so the interface can say *what* it is about
 * to dial, which on a phone is the difference between "unreachable" and
 * "unreachable because that is a LAN address and you are on mobile data".
 *
 * An empty list is a valid answer: a deployment running on its own
 * ServiceAccount has exactly one apiserver and nothing to switch between. The
 * interface hides the pickers rather than offering one that does nothing.
 */
export const GET: RequestHandler = () => {
	try {
		return json(clusterContexts());
	} catch (e) {
		// No usable kubeconfig at all. The rest of the application will fail on
		// its own, loudly; this endpoint only reports that there is nothing to
		// choose from, so the header does not grow a broken control.
		return json({ contexts: [], current: undefined, error: (e as Error).message });
	}
};
