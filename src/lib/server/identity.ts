import { error } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import {
	identityFromHeaders,
	impersonationFor,
	unidentified,
	type Identity
} from '../../../server/identity.js';

/**
 * Identity of the caller, as the web server sees it.
 *
 * Authentication happens *before* the app, in a sign-in proxy — authentik,
 * oauth2-proxy, Authelia — that validates the session and adds the user and
 * their groups as headers. `AUTH_PROXY` says which names it uses.
 *
 * Worth keeping in mind: those headers are only trustworthy if *every* request
 * goes through that proxy. A NetworkPolicy is what guarantees it (ingress
 * restricted to the proxy's pod), and it is why reading the headers is an
 * explicit opt-in (`TRUST_AUTH_HEADERS`): a deployment that forgets the
 * NetworkPolicy must not end up trusting a header anyone can set.
 */

export type { Identity } from '../../../server/identity.js';

export { ANONYMOUS } from '../../../server/identity.js';

/**
 * Reads the identity the sign-in proxy forwarded, if the deployment trusts it.
 *
 * Answers 401 when it should be there and is not. Every route that reaches the
 * cluster starts here, so none of them can forget to ask.
 */
export function identityFrom(request: Request): Identity {
	const identity = identityFromHeaders((name) => request.headers.get(name), env);
	if (unidentified(identity, env)) error(401, 'No identity came with this request: sign in again');
	return identity;
}

/**
 * Impersonation headers to add to apiserver calls.
 *
 * The kubeconfig the app holds is necessarily privileged. Impersonation gives
 * the user their real RBAC back and puts their name in the apiserver audit
 * trail instead of a lone technical account. The `oidc:` prefix reproduces
 * exactly the naming that switching to apiserver OIDC authentication will
 * produce, so that the ClusterRoleBindings written today still hold tomorrow.
 *
 * Disabled by default: without the matching RoleBindings everything would
 * return 403 and the app would look broken.
 */
export function impersonationHeaders(id: Identity): Array<[string, string]> {
	return impersonationFor(id, env);
}
