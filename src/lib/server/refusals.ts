/**
 * The proxy's one log line about RBAC.
 *
 * Plain TypeScript with no imports, so that `node --test` runs it as is.
 */

/**
 * Identities whose refusal was already logged.
 *
 * A user without RBAC gets a 403 on every probe, every thirty seconds: one
 * line per identity is what an operator needs, the rest is noise. Bounded,
 * since the keys come from request headers.
 */
const reportedRefusals = new Set<string>();
const MAX_REPORTED_REFUSALS = 200;

/**
 * Logs the first 401 or 403 for an identity, naming who the apiserver
 * evaluated. Every probe can be refused for weeks while the pod log says
 * nothing at all, when the cause, a group name the bindings do not know, is one
 * line away.
 */
export function reportRefusal(
	status: number,
	method: string,
	path: string,
	impersonation: Array<[string, string]>,
	log: (line: string) => void = console.warn
): void {
	if (status !== 401 && status !== 403) return;
	const user = impersonation.find(([name]) => name === 'Impersonate-User')?.[1];
	const groups = impersonation.filter(([name]) => name === 'Impersonate-Group').map(([, v]) => v);
	const key = `${status} ${user ?? ''} ${groups.join(',')}`;
	if (reportedRefusals.has(key) || reportedRefusals.size >= MAX_REPORTED_REFUSALS) return;
	reportedRefusals.add(key);
	const who = user
		? `${user}${groups.length ? ` (groups ${groups.join(', ')})` : ' (no group)'}`
		: 'the kubeconfig user';
	log(
		`guaita: the apiserver answered ${status} to ${method} /${path} as ${who}; ` +
			`later ${status}s for this identity are not logged`
	);
}

/** For tests: forget what was logged. */
export function resetReportedRefusals(): void {
	reportedRefusals.clear();
}
