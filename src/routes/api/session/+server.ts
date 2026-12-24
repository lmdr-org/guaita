import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { env } from '$env/dynamic/private';
import { identityFrom, impersonationHeaders } from '$lib/server/identity';

/**
 * Who am I, and what is this instance capable of.
 *
 * The client uses it to show the current user and to hide features disabled
 * server-side rather than offering them and failing.
 */
export const GET: RequestHandler = ({ request }) => {
	const identity = identityFrom(request);
	const impersonation = impersonationHeaders(identity);
	return json({
		identity,
		/**
		 * The names the apiserver evaluates, prefix included. It is what a
		 * ClusterRoleBinding has to name, and what the home screen prints when
		 * every probe is refused: the name of the group alone does not say
		 * which binding is missing.
		 */
		actingAs: impersonation.length
			? {
					user: impersonation.find(([h]) => h === 'Impersonate-User')?.[1],
					groups: impersonation.filter(([h]) => h === 'Impersonate-Group').map(([, v]) => v)
				}
			: null,
		features: {
			impersonation: env.IMPERSONATE_USERS === 'true',
			terminal: env.TERMINAL_ENABLED === 'true',
			pairing: env.PAIRING_ENABLED === 'true'
		},
		/**
		 * The toolbox is a pod like any other; what it needs is a shortcut.
		 * Declared by selector rather than by name because its name changes on
		 * every rollout — pinning the name would break it the first time the
		 * deployment is updated.
		 */
		toolbox:
			env.TERMINAL_ENABLED === 'true' && env.TOOLBOX_SELECTOR
				? {
						namespace: env.TOOLBOX_NAMESPACE ?? 'guaita',
						selector: env.TOOLBOX_SELECTOR,
						container: env.TOOLBOX_CONTAINER ?? undefined,
						shell: env.TOOLBOX_SHELL ?? '/bin/bash'
					}
				: null
	});
};
