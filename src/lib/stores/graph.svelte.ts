import { findResource, gvrOf } from '$lib/kube/discovery';
import { buildGraph, type Graph, type GroupBy } from '$lib/kube/graph';
import type { ApiResource, KubeObject, ListResult } from '$lib/kube/types';
import type { AppState } from './app.svelte';

/**
 * The objects worth drawing, and how to fetch each one.
 *
 * A curated list rather than everything discovery reports. A cluster serves
 * 250-odd types once CRDs are counted, almost none of which participate in the
 * chain anyone is trying to follow — and listing them all would cost a hundred
 * requests to draw the same picture.
 *
 * Addressed by group and plural name, never by version: the index keeps only
 * each group's preferred version, so a hardcoded `v1` silently matches nothing
 * on a cluster still serving `v1beta1`, and a probe that matches nothing looks
 * exactly like everything being fine.
 */
const WANTED: Array<{
	group: string;
	resource: string;
	/** `metadata` where the payload is irrelevant — or, for Secrets, unwelcome. */
	format?: 'object' | 'metadata';
	/** Read in every namespace, even when the view is about one: see `FLUX_KINDS`. */
	everywhere?: boolean;
	/** Where the usual cap would bite on an ordinary cluster. */
	limit?: number;
}> = [
	{ group: '', resource: 'pods' },
	{ group: '', resource: 'services' },
	{ group: '', resource: 'persistentvolumeclaims' },
	{ group: '', resource: 'persistentvolumes' },
	// Nodes and namespaces are never drawn in the flow — they become the frames
	// around it. Fetched all the same: a frame carries the object it stands for,
	// which is what lets it be tapped like anything else.
	{ group: '', resource: 'nodes' },
	{ group: '', resource: 'namespaces', format: 'metadata' },
	{ group: '', resource: 'configmaps', format: 'metadata' },
	{ group: '', resource: 'secrets', format: 'metadata' },
	{ group: 'apps', resource: 'deployments' },
	{ group: 'apps', resource: 'statefulsets' },
	{ group: 'apps', resource: 'daemonsets' },
	// Ten old revisions to a Deployment, by default. They are dropped before
	// anything is drawn, but the live ones sit among them in the listing.
	{ group: 'apps', resource: 'replicasets', limit: 3000 },
	{ group: 'batch', resource: 'jobs' },
	{ group: 'batch', resource: 'cronjobs' },
	{ group: 'networking.k8s.io', resource: 'ingresses' },
	{ group: 'gateway.networking.k8s.io', resource: 'httproutes' },
	{ group: 'traefik.io', resource: 'ingressroutes' },
	{ group: 'autoscaling', resource: 'horizontalpodautoscalers' },
	{ group: 'kustomize.toolkit.fluxcd.io', resource: 'kustomizations', everywhere: true },
	{ group: 'helm.toolkit.fluxcd.io', resource: 'helmreleases', everywhere: true },
	{ group: 'source.toolkit.fluxcd.io', resource: 'gitrepositories', everywhere: true },
	{ group: 'source.toolkit.fluxcd.io', resource: 'ocirepositories', everywhere: true },
	{ group: 'source.toolkit.fluxcd.io', resource: 'helmrepositories', everywhere: true },
	{ group: 'source.toolkit.fluxcd.io', resource: 'buckets', everywhere: true },
	{ group: 'external-secrets.io', resource: 'externalsecrets' },
	{ group: 'cert-manager.io', resource: 'certificates' }
];

/**
 * Kinds that are cheap, bounded and worth speaking about in the negative.
 *
 * Only these can produce a "missing" node. A Secret we listed and did not find
 * really is not there; a CRD we never asked for is simply unknown, and turning
 * our own blind spot into a red node would be worse than drawing nothing.
 */
const ANSWERABLE = ['Secret', 'ConfigMap', 'PersistentVolumeClaim', 'PersistentVolume', 'Service'];

/** Hard cap per type. One namespace with 4,000 secrets must not stall the view. */
const PER_KIND_LIMIT = 500;

export type GraphStatus = 'idle' | 'loading' | 'ready' | 'error';

/**
 * Everything the graph view needs, fetched once per namespace.
 *
 * A list and not a watch, deliberately. Two dozen watches against two dozen
 * collections is as many SSE streams, and the layout has to be recomputed
 * from scratch on every event anyway — a graph that re-ranks itself while you
 * are looking at it is unreadable. Refresh is a button.
 */
export class ClusterGraph {
	status = $state<GraphStatus>('idle');
	error = $state<string | undefined>(undefined);
	/** Types that answered, and the ones that refused. */
	skipped = $state<string[]>([]);
	/** Types refused across the cluster, and read in one namespace instead. */
	confined = $state<string[]>([]);
	/** Types with more objects than were read: links to the rest are not drawn. */
	truncated = $state<string[]>([]);
	fetchedAt = $state(0);

	#app: AppState;
	#objects = $state.raw<KubeObject[]>([]);
	#complete = $state.raw<string[]>([]);
	#scope = $state.raw<string | undefined>(undefined);
	/** Only the last load asked for may write its answer. */
	#run = 0;
	/** The cluster and the namespace the objects in hand came from. */
	#of = '';

	constructor(app: AppState) {
		this.#app = app;
	}

	/** The graph, rebuilt when the grouping changes but not re-fetched. */
	build(groupBy: GroupBy, limit: number, rootId?: string): Graph {
		return buildGraph(this.#objects, {
			groupBy,
			limit,
			rootId,
			complete: this.#complete,
			scope: this.#scope
		});
	}

	/**
	 * @param namespace the one to read, or none for all of them.
	 * @param home where to fall back when reading across the cluster is refused:
	 *   somebody confined to a namespace still gets what is in it, and is told
	 *   that the chain may go on outside.
	 */
	async load(namespace?: string, home = namespace): Promise<void> {
		const run = ++this.#run;
		// Said before the first wait: until something was read, the view must not
		// be able to call the cluster empty. A refresh keeps the picture up; what
		// belongs to another namespace or another cluster goes at once.
		this.status = 'loading';
		this.error = undefined;
		const of = `${this.#app.epoch} ${namespace ?? ''}`;
		if (of !== this.#of) {
			this.#of = of;
			this.#objects = [];
			this.skipped = this.confined = this.truncated = [];
		}

		const index = await this.#app.ensureDiscovery().catch(() => undefined);
		if (run !== this.#run) return;
		if (!index) {
			this.status = 'error';
			this.error = 'The type index is unavailable: nothing can be resolved.';
			return;
		}

		const targets = WANTED.map((want) => ({
			want,
			resource: findResource(index, want.group, want.resource)
		})).filter((t): t is { want: (typeof WANTED)[number]; resource: ApiResource } => !!t.resource);

		const skipped: string[] = [];
		const confined: string[] = [];
		const truncated: string[] = [];
		const complete: string[] = [];

		const results = await Promise.all(
			targets.map(async ({ want, resource }) => {
				// Asking for something the rules review already refuses costs a round
				// trip to be told so, and fills the console with 403s on every load.
				if (!this.#app.permissions.allows('list', gvrOf(resource))) {
					skipped.push(resource.kind);
					return [];
				}

				const limit = want.limit ?? PER_KIND_LIMIT;
				const read = async (within?: string) => {
					const list = (await this.#app.transport.list(gvrOf(resource), {
						format: want.format ?? 'object',
						limit,
						namespace: resource.namespaced ? within : undefined
					})) as ListResult;
					return list.items ?? [];
				};

				try {
					const within = want.everywhere ? undefined : namespace || undefined;
					let narrowed = false;
					const items = await read(within).catch((reason) => {
						if (within || !home || !resource.namespaced) throw reason;
						narrowed = true;
						return read(home);
					});
					if (narrowed) confined.push(resource.kind);

					// Items inside a List carry no `kind` of their own, and the graph
					// keys everything off it. Stamp it back before anything reads it.
					//
					// The metadata format needs stamping even though its items *do*
					// carry one: the apiserver sets `kind: PartialObjectMetadata`,
					// which names the wire format rather than the object. Trusting it
					// gave every Secret that identity — so nothing resolved
					// `Secret/ns/name`, and each one was drawn twice: once under its
					// wire kind, once as a red node for a reference that was in fact
					// satisfied.
					const stamped =
						want.format === 'metadata'
							? items.map((item) => ({ ...item, kind: resource.kind }))
							: items.map((item) => (item.kind ? item : { ...item, kind: resource.kind }));

					// Only exhaustive if the cap did not bite. A truncated list is a
					// blind spot, and a blind spot must not become a "missing" node.
					if (stamped.length >= limit) truncated.push(resource.kind);
					else if (!narrowed && ANSWERABLE.includes(resource.kind)) complete.push(resource.kind);

					return stamped;
				} catch {
					// One type refusing — RBAC, a webhook down, a CRD mid-upgrade —
					// is not a reason to show nothing. The view says which.
					skipped.push(resource.kind);
					return [];
				}
			})
		);

		if (run !== this.#run) return;
		this.#objects = results.flat();
		this.#complete = complete;
		this.#scope = namespace || undefined;
		this.skipped = skipped.sort();
		this.confined = confined.sort();
		this.truncated = truncated.sort();
		this.fetchedAt = Date.now();
		this.status = 'ready';
	}
}
