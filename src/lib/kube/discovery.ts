import { gvrKey } from './path';
import type { ApiResource, ApiResourceIndex, GVR } from './types';

/** Raw JSON getter, supplied by the transport (HTTP or Tauri IPC). */
export type GetJson = (path: string, accept?: string) => Promise<unknown>;

/**
 * Every group in one answer rather than one request each: two calls where a
 * cluster with a few operators needs forty. Served since Kubernetes 1.26; an
 * older apiserver ignores the first media types and answers as it always did.
 */
const AGGREGATED_ACCEPT = [
	'application/json;v=v2;g=apidiscovery.k8s.io;as=APIGroupDiscoveryList',
	'application/json;v=v2beta1;g=apidiscovery.k8s.io;as=APIGroupDiscoveryList',
	'application/json'
].join(',');

type AggregatedList = {
	kind?: string;
	items?: Array<{
		metadata?: { name?: string };
		versions?: Array<{
			version: string;
			resources?: Array<{
				resource: string;
				responseKind?: { kind: string };
				scope: 'Namespaced' | 'Cluster';
				singularResource?: string;
				verbs?: string[];
				shortNames?: string[];
				categories?: string[];
			}>;
		}>;
	}>;
};

type GroupList = {
	groups?: Array<{
		name: string;
		preferredVersion?: { groupVersion: string; version: string };
		versions?: Array<{ groupVersion: string; version: string }>;
	}>;
};

type ApiResourceList = {
	groupVersion?: string;
	resources?: Array<{
		name: string;
		singularName?: string;
		namespaced: boolean;
		kind: string;
		verbs?: string[];
		shortNames?: string[];
		categories?: string[];
	}>;
};

/** A resource without the `list` verb has no possible view in the app. */
function isListable(verbs: string[] | undefined): boolean {
	return !!verbs?.includes('list');
}

/** Runs tasks in waves: a phone on 4G will not hold 40 concurrent requests. */
async function pooled<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	const out: R[] = [];
	for (let i = 0; i < items.length; i += size) {
		out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
	}
	return out;
}

function indexOf(resources: ApiResource[]): ApiResourceIndex {
	const byKey = Object.fromEntries(
		resources.filter((r) => isListable(r.verbs)).map((r) => [gvrKey(r), r])
	);
	const all = Object.values(byKey).sort(
		(a, b) => a.kind.localeCompare(b.kind) || a.group.localeCompare(b.group)
	);
	return { byKey, all, fetchedAt: Date.now() };
}

/**
 * Builds the discovery index.
 *
 * Only the preferred version of each group is kept: showing `v1beta1` next to
 * `v1` for the same kind is a source of mistakes, not a feature. CRDs show up
 * with no dedicated code — that is the whole point.
 *
 * Throws when nothing answered. An empty index would be cached for ten minutes
 * and read as "this cluster serves nothing", when it was simply not reached.
 */
export async function discoverWith(getJson: GetJson): Promise<ApiResourceIndex> {
	const [core, named] = (await Promise.all([
		getJson('api', AGGREGATED_ACCEPT),
		getJson('apis', AGGREGATED_ACCEPT)
	])) as [AggregatedList, AggregatedList & GroupList];

	const lists = [core, named];
	if (!lists.every((list) => list?.kind === 'APIGroupDiscoveryList')) {
		return discoverEachGroup(getJson, named);
	}
	return indexOf(
		lists.flatMap((list) =>
			(list.items ?? []).flatMap(({ metadata, versions }) => {
				// Listed by order of preference: the first one is the group's own choice.
				const preferred = versions?.[0];
				return (preferred?.resources ?? []).map((r) => ({
					group: metadata?.name ?? '',
					version: preferred!.version,
					resource: r.resource,
					kind: r.responseKind?.kind ?? r.resource,
					namespaced: r.scope === 'Namespaced',
					verbs: r.verbs ?? [],
					shortNames: r.shortNames,
					categories: r.categories,
					singular: r.singularResource || (r.responseKind?.kind ?? r.resource).toLowerCase()
				}));
			})
		)
	);
}

/** The older way: the list of groups, then one request for each. */
async function discoverEachGroup(getJson: GetJson, apis: GroupList): Promise<ApiResourceIndex> {
	const groupVersions: string[] = ['v1'];
	for (const g of apis.groups ?? []) {
		const gv = g.preferredVersion?.groupVersion ?? g.versions?.[0]?.groupVersion;
		if (gv) groupVersions.push(gv);
	}

	let failure: unknown;
	const lists = await pooled(groupVersions, 8, async (gv) => {
		const path = gv === 'v1' ? 'api/v1' : `apis/${gv}`;
		try {
			return { gv, list: (await getJson(path)) as ApiResourceList };
		} catch (e) {
			// One unreachable group (a dead aggregation webhook) must not take
			// the whole discovery down: that happens often and is harmless.
			failure ??= e;
			return { gv, list: null };
		}
	});
	if (lists.every(({ list }) => !list)) throw failure;

	const resources: ApiResource[] = [];

	for (const { gv, list } of lists) {
		if (!list) continue;
		const slash = gv.indexOf('/');
		const group = slash === -1 ? '' : gv.slice(0, slash);
		const version = slash === -1 ? gv : gv.slice(slash + 1);

		for (const r of list.resources ?? []) {
			// `pods/log`, `deployments/scale`… are subresources: they have no
			// standalone existence in a list.
			if (r.name.includes('/')) continue;
			resources.push({
				group,
				version,
				resource: r.name,
				kind: r.kind,
				namespaced: r.namespaced,
				verbs: r.verbs ?? [],
				shortNames: r.shortNames,
				categories: r.categories,
				singular: r.singularName || r.kind.toLowerCase()
			});
		}
	}
	return indexOf(resources);
}

/**
 * Resolves user input to a resource: `po`, `pods`, `Pod`, `pods.apps`,
 * `kustomizations.kustomize.toolkit.fluxcd.io`. This is what makes the command
 * palette usable with a thumb.
 */
export function resolveResource(index: ApiResourceIndex, input: string): ApiResource | undefined {
	const q = input.trim().toLowerCase();
	if (!q) return undefined;

	const [head, ...rest] = q.split('.');
	const wantedGroup = rest.join('.');
	const candidates = wantedGroup
		? index.all.filter((r) => r.group === wantedGroup || r.group.endsWith(`.${wantedGroup}`))
		: index.all;

	return (
		candidates.find((r) => r.resource === head) ??
		candidates.find((r) => r.singular === head) ??
		candidates.find((r) => r.kind.toLowerCase() === head) ??
		candidates.find((r) => r.shortNames?.some((s) => s.toLowerCase() === head))
	);
}

/** Fuzzy match score, used to rank the command palette. */
export function matchScore(r: ApiResource, query: string): number {
	const q = query.trim().toLowerCase();
	if (!q) return 1;
	const names = [r.resource, r.singular ?? '', r.kind.toLowerCase(), ...(r.shortNames ?? [])];
	let best = 0;
	for (const n of names) {
		const name = n.toLowerCase();
		if (name === q) best = Math.max(best, 100);
		else if (name.startsWith(q)) best = Math.max(best, 80 - name.length);
		else if (name.includes(q)) best = Math.max(best, 50 - name.length);
	}
	// Core and `apps` resources are the ones people look for most often: on a
	// name tie, they come first.
	if (best > 0 && (r.group === '' || r.group === 'apps')) best += 5;
	return best;
}

export function findByKind(index: ApiResourceIndex, kind: string): ApiResource | undefined {
	return index.all.find((r) => r.kind === kind);
}

/**
 * Resolves an object reference — `involvedObject`, an ownerReference — to the
 * resource that serves it.
 *
 * `apiVersion` is tried first because kind alone is ambiguous: a cluster with
 * both `networking.k8s.io/Ingress` and a CRD named Ingress would otherwise
 * route to whichever came first in discovery.
 */
/**
 * Finds a resource by group and plural name, whatever version the cluster
 * serves it at.
 *
 * Versions must not be hardcoded by callers: the index keeps only each group's
 * *preferred* version, so `external-secrets.io/v1/externalsecrets` silently
 * matches nothing on a cluster that still serves `v1beta1` — and a probe that
 * matches nothing reports no problem, which reads exactly like everything
 * being fine.
 */
export function findResource(
	index: ApiResourceIndex,
	group: string,
	resource: string
): ApiResource | undefined {
	return index.all.find((r) => r.group === group && r.resource === resource);
}

export function findByRef(
	index: ApiResourceIndex,
	ref: { kind?: string; apiVersion?: string }
): ApiResource | undefined {
	if (!ref.kind) return undefined;

	if (ref.apiVersion) {
		const [group, version] = ref.apiVersion.includes('/')
			? ref.apiVersion.split('/')
			: ['', ref.apiVersion];
		const exact = index.all.find(
			(r) => r.kind === ref.kind && r.group === group && r.version === version
		);
		if (exact) return exact;
	}

	return findByKind(index, ref.kind);
}

export function gvrOf(r: ApiResource): GVR {
	return { group: r.group, version: r.version, resource: r.resource };
}
