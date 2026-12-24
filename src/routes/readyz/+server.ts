import { text } from '@sveltejs/kit';
import { clusterAccess } from '$lib/server/cluster';

/** Readiness: the cluster credential is readable and usable. An error here
 *  means a broken configuration, not a cluster outage. */
export const GET = () => {
	try {
		clusterAccess();
		return text('ok');
	} catch (e) {
		return text(`cluster credential unavailable: ${e}`, { status: 503 });
	}
};
