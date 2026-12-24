/**
 * Caller identity, shared by the SvelteKit server and the WebSocket wrapper.
 *
 * Same reasoning as `kubeconfig.js`: the wrapper handles the upgrade before
 * SvelteKit exists, so it cannot import `$lib` or `$env`. An exec session must
 * be impersonated by exactly the same rules as an ordinary request — a second
 * implementation is how a terminal ends up running with more rights than the
 * list view that opened it.
 */

/** @typedef {{ username: string, email?: string, displayName?: string, groups: string[], authenticated: boolean }} Identity */

/** @type {Identity} */
export const ANONYMOUS = { username: 'anonymous', groups: [], authenticated: false };

/**
 * What each sign-in proxy calls the headers it adds, for `AUTH_PROXY`.
 *
 * @type {Record<string, { user: string, groups: string, name?: string, email?: string }>}
 */
const PROXIES = {
	authentik: {
		user: 'x-authentik-username',
		groups: 'x-authentik-groups',
		name: 'x-authentik-name',
		email: 'x-authentik-email'
	},
	'oauth2-proxy': {
		user: 'x-auth-request-user',
		groups: 'x-auth-request-groups',
		name: 'x-auth-request-preferred-username',
		email: 'x-auth-request-email'
	},
	authelia: {
		user: 'remote-user',
		groups: 'remote-groups',
		name: 'remote-name',
		email: 'remote-email'
	}
};

/**
 * The header names in force: a known proxy, or names given one by one.
 *
 * An unknown proxy throws. Falling back to a default would leave everybody
 * unrecognised, with nothing to say that a word was misspelt.
 *
 * @param {Record<string, string | undefined>} env
 */
function headerNames(env) {
	const proxy = env.AUTH_PROXY || 'authentik';
	const known = PROXIES[proxy];
	if (!known) {
		throw new Error(`AUTH_PROXY=${proxy} is not one of ${Object.keys(PROXIES).join(', ')}`);
	}
	return {
		...known,
		user: env.AUTH_HEADER_USER || known.user,
		groups: env.AUTH_HEADER_GROUPS || known.groups
	};
}

/** authentik separates groups with `|`, other proxies with `,`. */
function splitGroups(/** @type {string | null | undefined} */ raw) {
	if (!raw) return [];
	return raw
		.split(/[|,]/)
		.map((g) => g.trim())
		.filter(Boolean);
}

/**
 * @param {(name: string) => string | null | undefined} header
 * @param {Record<string, string | undefined>} env
 * @returns {Identity}
 */
export function identityFromHeaders(header, env) {
	if (env.TRUST_AUTH_HEADERS !== 'true') return ANONYMOUS;

	const names = headerNames(env);
	const username = header(names.user);
	if (!username) return ANONYMOUS;

	return {
		username,
		email: (names.email && header(names.email)) || undefined,
		displayName: (names.name && header(names.name)) || undefined,
		groups: splitGroups(header(names.groups)),
		authenticated: true
	};
}

/**
 * True when the deployment says who people are, and this request does not.
 *
 * It must be refused, never served: without an identity there is nobody to
 * impersonate, and the call would go out with the server's own rights.
 *
 * @param {Identity} id
 * @param {Record<string, string | undefined>} env
 */
export const unidentified = (id, env) => env.TRUST_AUTH_HEADERS === 'true' && !id.authenticated;

/**
 * Impersonation headers to add to apiserver calls.
 *
 * `Impersonate-Group` is repeatable: the apiserver expects one occurrence per
 * group, not a comma-separated list. Hence a list of pairs rather than an
 * object, which cannot carry a duplicate.
 *
 * `IMPERSONATE_GROUPS` narrows them, by their names without the prefix. The
 * apiserver refuses a request whole when it names one group the credential may
 * not impersonate, so a credential limited to a few groups needs the others left
 * out here. Unset forwards them all, which only a credential allowed to
 * impersonate any group can afford.
 *
 * @param {Identity} id
 * @param {Record<string, string | undefined>} env
 * @returns {Array<[string, string]>}
 */
export function impersonationFor(id, env) {
	if (env.IMPERSONATE_USERS !== 'true' || !id.authenticated) return [];

	const prefix = env.IMPERSONATE_PREFIX ?? 'oidc:';
	const only = splitGroups(env.IMPERSONATE_GROUPS);
	const groups = only.length ? id.groups.filter((g) => only.includes(g)) : id.groups;
	return [
		['Impersonate-User', `${prefix}${id.username}`],
		...groups.map((g) => /** @type {[string, string]} */ (['Impersonate-Group', `${prefix}${g}`]))
	];
}
