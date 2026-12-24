import { healthOf, type Health } from './health';
import type { KubeObject } from './types';

/**
 * Turning a pile of objects into the graph a person has in their head.
 *
 * Kubernetes stores almost none of these relationships as a link. Ownership is
 * the only explicit one; everything else is a selector, a name in a field, or
 * a label convention — reconstructed here, in one place, with no rendering
 * concern. That is what makes the rules readable and testable, and it is why
 * this file knows nothing about SvelteFlow.
 */

/** How two resources are related. Shown on the edge and in the drawer. */
export type Relation =
	/** `ownerReferences`: the only link the apiserver stores itself. */
	| 'owns'
	/** A Flux Kustomization or HelmRelease applied it. From labels. */
	| 'applies'
	/** A Service's selector matches these pods. */
	| 'selects'
	/** An Ingress, an HTTPRoute or an IngressRoute sends traffic to this Service. */
	| 'routes'
	/** A pod mounts this Secret, ConfigMap or PVC; an Ingress serves its certificate. */
	| 'mounts'
	/** A PVC is bound to this PV, an ExternalSecret or a Certificate writes this Secret. */
	| 'binds'
	/** A Flux source this Kustomization or HelmRelease is built from. */
	| 'feeds'
	/** An autoscaler sets the replicas of this workload. */
	| 'scales'
	/** The pod is scheduled on this node. */
	| 'runs on';

/**
 * Edge colour, as asked for: green when it is fine, orange while it is still
 * happening, red when it is not.
 *
 * Three states and not the five of `Tone`, because an edge is read at a glance
 * and from a distance. `warn` and `error` both mean "go look", so they share a
 * colour here even though the badge inside the node keeps them apart.
 */
export type EdgeTone = 'ok' | 'pending' | 'broken';

/**
 * Waiting reasons that mean "not yet" rather than "not working".
 *
 * The distinction is the whole point of the orange: a pod pulling its image is
 * something you wait for, a pod that cannot pull it is something you fix. The
 * apiserver puts both in `phase: Pending`, and only the waiting reason tells
 * them apart.
 */
const IN_FLIGHT = new Set(['ContainerCreating', 'PodInitializing', 'Pending', 'Created']);

/** True while the object is still on its way to wherever it is going. */
function stillHappening(object: KubeObject): boolean {
	if (object.metadata.deletionTimestamp) return true;

	if (object.kind === 'Pod' && object.status?.phase === 'Pending') {
		// A pod nothing will ever schedule is not in flight, however Pending it
		// looks. The scheduler says so on this condition, and it is the one case
		// where a Pending pod deserves red.
		const scheduled = (object.status?.conditions ?? []).find(
			(c: { type: string }) => c.type === 'PodScheduled'
		);
		if (scheduled?.status === 'False' && scheduled?.reason === 'Unschedulable') return false;

		const waiting = [
			...(object.status?.initContainerStatuses ?? []),
			...(object.status?.containerStatuses ?? [])
		]
			.map((c: { state?: { waiting?: { reason?: string } } }) => c.state?.waiting?.reason)
			.filter((r: string | undefined): r is string => !!r);

		// No container status yet means the kubelet has not reported in — which
		// is itself the earliest stage of being created.
		return waiting.length === 0 || waiting.every((reason) => IN_FLIGHT.has(reason));
	}

	// A volume waiting on its provisioner, which is the normal first minute of
	// a PVC's life.
	if (object.kind === 'PersistentVolumeClaim' && object.status?.phase === 'Pending') return true;

	return false;
}

/**
 * Colour of the edge pointing *at* this object.
 *
 * `unknown` deliberately reads as ok. A Secret, a ConfigMap or a Service has
 * no status to inspect: existing is the only thing it can tell us, and
 * colouring every one of them grey would drown the greens and reds that do
 * mean something. What actually matters — a reference to something that is not
 * there — is not an unknown node, it is a missing one, and `buildGraph` marks
 * those explicitly.
 */
export function edgeToneOf(health: Health, object?: KubeObject): EdgeTone {
	if (object && stillHappening(object)) return 'pending';

	switch (health.tone) {
		case 'progressing':
			return 'pending';
		case 'warn':
		case 'error':
			return 'broken';
		default:
			return 'ok';
	}
}

export type GraphNode = {
	/** `kind/namespace/name`. Stable, and derivable from a reference. */
	id: string;
	kind: string;
	name: string;
	namespace?: string;
	health: Health;
	object: KubeObject;
	/** Group this node sits in, when grouping is on. */
	group?: string;
	/**
	 * Referenced by something, but absent from the cluster.
	 *
	 * Only ever set for kinds we listed exhaustively — see `complete`. Without
	 * this, a pod mounting a Secret that does not exist draws no edge at all
	 * and the failure becomes invisible, which is the opposite of what a
	 * diagnostic view is for.
	 */
	missing?: boolean;
};

export type GraphEdge = {
	id: string;
	source: string;
	target: string;
	relation: Relation;
	tone: EdgeTone;
};

/**
 * A container drawn around the nodes that belong together.
 *
 * It carries the object it stands for, when there is one, so the box can be
 * tapped like any other node: a Node's box answers "what is this machine doing"
 * without a Node sitting in the middle of the graph as if a pod pointed at it.
 */
export type GraphGroup = {
	id: string;
	label: string;
	kind?: string;
	object?: KubeObject;
	health?: Health;
};

export type Graph = {
	nodes: GraphNode[];
	edges: GraphEdge[];
	/** Containers, in the order they should be laid out. */
	groups: GraphGroup[];
	/** Objects left out by the cap, so the view can say so. */
	omitted: number;
	/** Old revisions left out: ReplicaSets a Deployment scaled down to nothing. */
	retired: number;
};

export type GroupBy = 'namespace' | 'node' | 'none';

export const FLUX_KUSTOMIZE_NAME = 'kustomize.toolkit.fluxcd.io/name';
export const FLUX_KUSTOMIZE_NS = 'kustomize.toolkit.fluxcd.io/namespace';
export const FLUX_HELM_NAME = 'helm.toolkit.fluxcd.io/name';
export const FLUX_HELM_NS = 'helm.toolkit.fluxcd.io/namespace';

/**
 * What Flux works from and with.
 *
 * These sit at the top of nearly every chain, and nearly always in a namespace
 * of their own: a graph that reads one namespace has to fetch them everywhere,
 * or every chain in it stops one step short of the answer.
 */
export const FLUX_KINDS = new Set([
	'Kustomization',
	'HelmRelease',
	'GitRepository',
	'OCIRepository',
	'HelmRepository',
	'Bucket'
]);

/**
 * Kinds that are only ever containers, never boxes in the flow.
 *
 * A Node is not something a pod *depends on* the way it depends on a secret —
 * it is where the pod is. Drawn as a node it collected an edge from every pod
 * in the cluster and pulled the layout apart; drawn as a frame it answers the
 * same question by position, and shows at a glance when one namespace is
 * spread over several machines.
 *
 * A Namespace is the same argument one level up.
 */
export const CONTAINER_KINDS = new Set(['Node', 'Namespace']);

/**
 * Kinds that are only worth drawing when something points at them.
 *
 * These are pure dependencies: a Secret nobody mounts, a PersistentVolume no
 * claim is bound to. They are also the ones fetched unfiltered — PVs are
 * cluster-scoped, so narrowing to a namespace does nothing to them, and the
 * view filled up with a column of `pvc-0a58ac72-…` belonging to other
 * namespaces entirely.
 *
 * Anything namespaced and unconnected stays: an unbound PVC or a Deployment
 * with no pods is a finding, not noise.
 */
const DEPENDENCY_KINDS = new Set(['Secret', 'ConfigMap', 'PersistentVolume', 'ServiceAccount']);

export const idOf = (kind: string, namespace: string | undefined, name: string) =>
	`${kind}/${namespace ?? ''}/${name}`;

const nodeId = (o: KubeObject) => idOf(o.kind ?? '', o.metadata.namespace, o.metadata.name);

/** Every value of `selector` is present and equal in `labels`. */
function selectorMatches(
	selector: Record<string, string> | undefined,
	labels: Record<string, string> | undefined
): boolean {
	if (!selector || !Object.keys(selector).length) return false;
	if (!labels) return false;
	return Object.entries(selector).every(([k, v]) => labels[k] === v);
}

/** What a pod reaches for by name, and whether it can start without it. */
type Reference = { kind: 'Secret' | 'ConfigMap'; name: string; optional: boolean };

/**
 * Every Secret and ConfigMap a pod spec names, however it reaches for them.
 *
 * `optional` is carried along because it decides what absence means. A pod that
 * declares it can do without a Secret is healthy when that Secret is not there,
 * and a red box for it is a false alarm. Named twice, one of them firm, it is
 * needed.
 */
function referencesOf(spec: Record<string, any>): Reference[] {
	const out = new Map<string, Reference>();

	const add = (kind: Reference['kind'], name: string | undefined, optional?: boolean) => {
		// Kubernetes puts this one in every pod that has a service account token.
		// Drawn, it ties the whole namespace together and says nothing.
		if (!name || name === 'kube-root-ca.crt') return;
		const key = `${kind}/${name}`;
		out.set(key, { kind, name, optional: !!optional && (out.get(key)?.optional ?? true) });
	};

	for (const volume of spec.volumes ?? []) {
		add('Secret', volume.secret?.secretName, volume.secret?.optional);
		add('ConfigMap', volume.configMap?.name, volume.configMap?.optional);
		for (const source of volume.projected?.sources ?? []) {
			add('Secret', source.secret?.name, source.secret?.optional);
			add('ConfigMap', source.configMap?.name, source.configMap?.optional);
		}
	}
	for (const pull of spec.imagePullSecrets ?? []) add('Secret', pull.name);

	for (const container of [...(spec.containers ?? []), ...(spec.initContainers ?? [])]) {
		for (const from of container.envFrom ?? []) {
			add('Secret', from.secretRef?.name, from.secretRef?.optional);
			add('ConfigMap', from.configMapRef?.name, from.configMapRef?.optional);
		}
		for (const env of container.env ?? []) {
			const { secretKeyRef, configMapKeyRef } = env.valueFrom ?? {};
			add('Secret', secretKeyRef?.name, secretKeyRef?.optional);
			add('ConfigMap', configMapKeyRef?.name, configMapKeyRef?.optional);
		}
	}

	return [...out.values()];
}

/** Services an Ingress sends traffic to. */
function backendServicesOf(spec: Record<string, any>): string[] {
	const out = new Set<string>();
	if (spec.defaultBackend?.service?.name) out.add(spec.defaultBackend.service.name);
	for (const rule of spec.rules ?? []) {
		for (const path of rule.http?.paths ?? []) {
			if (path.backend?.service?.name) out.add(path.backend.service.name);
			// Pre-1.19 spelling, still emitted by some controllers.
			if (typeof path.backend?.serviceName === 'string') out.add(path.backend.serviceName);
		}
	}
	return [...out];
}

/**
 * The same, for the two shapes that carry a list of references: the Gateway
 * API's `rules[].backendRefs` and Traefik's `routes[].services`. Both may point
 * at something that is not a Service, which is left alone.
 */
function routedServicesOf(spec: Record<string, any>): Array<{ name: string; namespace?: string }> {
	return [
		...(spec.rules ?? []).flatMap((rule: { backendRefs?: unknown[] }) => rule.backendRefs ?? []),
		...(spec.routes ?? []).flatMap((route: { services?: unknown[] }) => route.services ?? [])
	].filter((ref) => ref?.name && (ref.kind ?? 'Service') === 'Service');
}

/** The source a Kustomization or a HelmRelease is built from. */
function sourceIdOf(node: GraphNode | undefined): string | undefined {
	if (node?.kind !== 'Kustomization' && node?.kind !== 'HelmRelease') return undefined;
	const spec = (node.object.spec ?? {}) as Record<string, any>;
	const ref = spec.sourceRef ?? spec.chart?.spec?.sourceRef ?? spec.chartRef;
	if (!ref?.kind || !ref?.name) return undefined;
	return idOf(ref.kind, ref.namespace ?? node.namespace, ref.name);
}

/**
 * A revision a Deployment has moved on from.
 *
 * Kept by the apiserver for a rollback, ten to a Deployment by default: on a
 * real cluster they were 427 ReplicaSets out of 548, each a box that says
 * nothing about what is running now.
 */
function isRetired(object: KubeObject): boolean {
	return (
		object.kind === 'ReplicaSet' &&
		object.spec?.replicas === 0 &&
		!object.status?.replicas &&
		!!object.metadata.ownerReferences?.some((ref) => ref.kind === 'Deployment')
	);
}

/** Neighbours of each node, walked one way or the other. */
type Adjacency = Map<string, GraphEdge[]>;

function adjacency(edges: GraphEdge[], from: 'source' | 'target'): Adjacency {
	const out: Adjacency = new Map();
	for (const edge of edges) {
		const list = out.get(edge[from]);
		if (list) list.push(edge);
		else out.set(edge[from], [edge]);
	}
	return out;
}

/**
 * Adds to `into` everything above `start`, all the way up.
 *
 * No hop limit: going up only ever narrows. Pod, ReplicaSet, Deployment,
 * HelmRelease, Kustomization, the Kustomization that applied that one, its Git
 * repository — seven steps, and stopping at any of them leaves out the one
 * where the change has to be made.
 */
function climb(
	inbound: Adjacency,
	start: Iterable<string>,
	into: Set<string>,
	through?: Set<Relation>
): void {
	const pending = [...start];
	for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
		for (const edge of inbound.get(id) ?? []) {
			if (into.has(edge.source) || (through && !through.has(edge.relation))) continue;
			into.add(edge.source);
			pending.push(edge.source);
		}
	}
}

/** The order chains are drawn in, after what is broken: by what they end in. */
const RANK = [
	new Set(['Pod']),
	new Set([...FLUX_KINDS, 'Deployment', 'StatefulSet', 'DaemonSet', 'CronJob']),
	new Set(['ReplicaSet', 'Job', 'Service', 'Ingress', 'HTTPRoute', 'IngressRoute'])
];

/**
 * Keeps at most `limit` nodes, a whole chain at a time.
 *
 * What is broken first: the cap must never be the reason a failure is off the
 * picture. Then pod by pod, each with everything above it. Cutting the list of
 * nodes instead left two hundred pods floating without the workload they
 * belong to, which reads as two hundred orphans.
 */
function capped(
	nodes: GraphNode[],
	edges: GraphEdge[],
	limit: number,
	rootId?: string
): { nodes: GraphNode[]; edges: GraphEdge[]; omitted: number } {
	if (nodes.length <= limit) return { nodes, edges, omitted: 0 };

	const rank = (node: GraphNode): number => {
		if (node.id === rootId) return -2;
		if (node.missing || node.health.tone === 'error' || node.health.tone === 'warn') return -1;
		const at = RANK.findIndex((kinds) => kinds.has(node.kind));
		return at === -1 ? RANK.length : at;
	};

	const inbound = adjacency(edges, 'target');
	const kept = new Set<string>();
	const ends = nodes
		.map((node) => ({ id: node.id, rank: rank(node) }))
		// Stable, so what the apiserver listed first stays first within a rank.
		.sort((a, b) => a.rank - b.rank);

	for (const end of ends) {
		if (kept.has(end.id)) continue;
		const chain = new Set([end.id]);
		climb(inbound, [end.id], chain);
		const added = [...chain].filter((id) => !kept.has(id));
		if (kept.size + added.length > limit) {
			// Past the failures, the first chain that does not fit is the end: going
			// on would fill the gap with workloads whose pods were just left out.
			if (end.rank < 0) continue;
			break;
		}
		for (const id of added) kept.add(id);
	}

	return {
		nodes: nodes.filter((n) => kept.has(n.id)),
		edges: edges.filter((e) => kept.has(e.source) && kept.has(e.target)),
		omitted: nodes.length - kept.size
	};
}

/**
 * Builds the graph.
 *
 * @param objects everything to consider. Objects missing a `kind` are dropped:
 *   items inside a List do not carry one, and a node with no kind cannot be
 *   linked, drawn or opened.
 * @param groupBy what the containers represent. `node` only groups what is
 *   actually scheduled — a Secret does not live on a machine.
 * @param limit hard cap on nodes drawn. A real cluster has thousands of objects
 *   and a phone will not draw them; refusing past a point and saying so beats
 *   freezing. Applied last, once every link is known: cutting the input instead
 *   kept the first kinds listed and dropped what they belong to.
 * @param complete kinds the caller listed exhaustively for this scope. Only
 *   these can produce "missing" nodes: for anything else, an absent target
 *   means we did not look, not that it is not there, and inventing a red node
 *   out of our own blind spot would be worse than drawing nothing.
 * @param scope the one namespace being looked at. Flux objects from elsewhere
 *   are drawn only when something in it comes from them, and nothing is said to
 *   be missing from a namespace that was not read.
 * @param rootId an object the view is about, which is drawn whatever the rules
 *   below would do with it.
 */
export function buildGraph(
	objects: KubeObject[],
	{
		groupBy = 'namespace',
		limit = 400,
		complete,
		scope,
		rootId
	}: {
		groupBy?: GroupBy;
		limit?: number;
		complete?: Iterable<string>;
		scope?: string;
		rootId?: string;
	} = {}
): Graph {
	const usable = objects.filter((o) => o.kind && o.metadata?.name);
	const kept = usable.filter((o) => !isRetired(o) || nodeId(o) === rootId);
	const retired = usable.length - kept.length;

	const byId = new Map<string, GraphNode>();
	const nodes: GraphNode[] = [];

	/** Nodes and Namespaces, kept aside to back the containers they become. */
	const containers = new Map<string, KubeObject>();

	for (const object of kept) {
		const id = nodeId(object);
		// The same object can arrive twice when several lists overlap.
		if (byId.has(id)) continue;

		if (CONTAINER_KINDS.has(object.kind!)) {
			containers.set(`${object.kind}/${object.metadata.name}`, object);
			continue;
		}

		const node: GraphNode = {
			id,
			kind: object.kind!,
			name: object.metadata.name,
			namespace: object.metadata.namespace,
			health: healthOf(object),
			object
		};
		byId.set(id, node);
		nodes.push(node);
	}

	/** Index by uid, for ownerReferences, which carry a uid and not a name. */
	const byUid = new Map<string, GraphNode>();
	for (const node of nodes) {
		if (node.object.metadata.uid) byUid.set(node.object.metadata.uid, node);
	}

	const edges: GraphEdge[] = [];
	const seen = new Set<string>();

	const link = (source: string, target: string, relation: Relation) => {
		if (source === target) return;
		const from = byId.get(source);
		const to = byId.get(target);
		// Both ends have to be on screen. A dangling edge is worse than a
		// missing one: it draws a line to nothing and reads as a broken link.
		if (!from || !to) return;

		// One line between two boxes, whatever the number of reasons for it: an
		// ExternalSecret both owns the Secret it writes and names it.
		const id = `${source}->${target}`;
		if (seen.has(id)) return;
		seen.add(id);

		// The colour describes the *target*: an edge answers "is what this
		// depends on in good shape", so a healthy Deployment pointing at a
		// crash-looping pod has to show red on that edge, not green.
		edges.push({
			id,
			source,
			target,
			relation,
			tone: to.missing ? 'broken' : edgeToneOf(to.health, to.object)
		});
	};

	/** Kinds we can speak about in the negative. */
	const answerable = new Set(complete ?? []);

	/**
	 * Links to a named reference, conjuring a placeholder when the target is
	 * provably absent.
	 *
	 * Only for references that name their target. A selector matching nothing
	 * has no name to draw, and an ownerReference whose owner is out of scope is
	 * routine rather than broken.
	 */
	const linkNamed = (
		source: string,
		kind: string,
		namespace: string | undefined,
		name: string,
		relation: Relation
	) => {
		const target = idOf(kind, namespace, name);

		const read = !scope || !namespace || namespace === scope;
		if (!byId.has(target) && answerable.has(kind) && read) {
			const placeholder: GraphNode = {
				id: target,
				kind,
				name,
				namespace,
				health: { tone: 'error', label: 'Not found' },
				object: { kind, metadata: { name, namespace } },
				missing: true
			};
			byId.set(target, placeholder);
			nodes.push(placeholder);
		}

		link(source, target, relation);
	};

	/** Objects with a controller inside the graph: Flux should not re-claim them. */
	const owned = new Set<string>();

	for (const node of nodes) {
		for (const ref of node.object.metadata.ownerReferences ?? []) {
			// The uid is the authority, but only when the object it lands on is
			// the kind the reference claims. Guarding on that costs one
			// comparison and turns a mismatch into "owner not found" — which the
			// name lookup below then answers correctly — instead of an edge drawn
			// with confidence to the wrong object.
			const byUidMatch = byUid.get(ref.uid);
			const parent =
				byUidMatch?.kind === ref.kind
					? byUidMatch
					: byId.get(idOf(ref.kind, node.namespace, ref.name));
			if (!parent) continue;
			link(parent.id, node.id, 'owns');
			owned.add(node.id);
		}
	}

	const podsIn = new Map<string | undefined, GraphNode[]>();
	for (const node of nodes) {
		if (node.kind !== 'Pod') continue;
		const list = podsIn.get(node.namespace);
		if (list) list.push(node);
		else podsIn.set(node.namespace, [node]);
	}

	// Snapshot: `linkNamed` appends placeholders to `nodes`, and iterating a
	// list that grows underneath would walk into them and try to resolve the
	// references of objects that do not exist.
	for (const node of [...nodes]) {
		const object = node.object;
		const spec = (object.spec ?? {}) as Record<string, any>;
		const labels = object.metadata.labels ?? {};

		// --- Flux ----------------------------------------------------------
		//
		// Only to objects nothing else already owns. Flux labels the whole
		// tree it applied, pods included, so without this test a Kustomization
		// would sprout an edge to every ReplicaSet and Pod under it and the
		// ownership chain would disappear into the noise.
		if (!owned.has(node.id)) {
			const ks = labels[FLUX_KUSTOMIZE_NAME];
			if (ks) {
				const by = idOf('Kustomization', labels[FLUX_KUSTOMIZE_NS], ks);
				// `flux bootstrap` has the first Kustomization apply the repository it
				// is itself built from. Both are true and together they are a loop,
				// with no top to climb to: the repository is the top.
				if (sourceIdOf(byId.get(by)) !== node.id) link(by, node.id, 'applies');
			}

			const hr = labels[FLUX_HELM_NAME];
			if (hr) link(idOf('HelmRelease', labels[FLUX_HELM_NS], hr), node.id, 'applies');
		}

		const source = sourceIdOf(node);
		if (source) link(source, node.id, 'feeds');

		switch (object.kind) {
			case 'Service': {
				// Straight to the pods rather than through the workload: a Service
				// selector is evaluated against pods, and drawing it any other way
				// would hide the case where it matches none of them.
				for (const other of podsIn.get(node.namespace) ?? []) {
					if (selectorMatches(spec.selector, other.object.metadata.labels)) {
						link(node.id, other.id, 'selects');
					}
				}
				break;
			}

			case 'Ingress': {
				for (const service of backendServicesOf(spec)) {
					linkNamed(node.id, 'Service', node.namespace, service, 'routes');
				}
				for (const tls of spec.tls ?? []) {
					if (tls.secretName) {
						linkNamed(node.id, 'Secret', node.namespace, tls.secretName, 'mounts');
					}
				}
				break;
			}

			case 'HTTPRoute':
			case 'IngressRoute': {
				for (const ref of routedServicesOf(spec)) {
					linkNamed(node.id, 'Service', ref.namespace ?? node.namespace, ref.name, 'routes');
				}
				if (spec.tls?.secretName) {
					linkNamed(node.id, 'Secret', node.namespace, spec.tls.secretName, 'mounts');
				}
				break;
			}

			case 'HorizontalPodAutoscaler': {
				const { kind, name } = spec.scaleTargetRef ?? {};
				if (kind && name) link(node.id, idOf(kind, node.namespace, name), 'scales');
				break;
			}

			case 'Certificate': {
				// Not `linkNamed`: a certificate still being issued has not written
				// its Secret yet, and the Certificate says so better than a red box.
				if (spec.secretName) {
					link(node.id, idOf('Secret', node.namespace, spec.secretName), 'binds');
				}
				break;
			}

			case 'PersistentVolumeClaim': {
				if (spec.volumeName) {
					linkNamed(node.id, 'PersistentVolume', undefined, spec.volumeName, 'binds');
				}
				break;
			}

			case 'ExternalSecret': {
				// `target.name` is optional and defaults to the ExternalSecret's own
				// name — the most common spelling is the one that omits it.
				const target = spec.target?.name ?? node.name;
				linkNamed(node.id, 'Secret', node.namespace, target, 'binds');
				break;
			}

			case 'Pod': {
				for (const volume of spec.volumes ?? []) {
					const claim = volume.persistentVolumeClaim?.claimName;
					if (claim) linkNamed(node.id, 'PersistentVolumeClaim', node.namespace, claim, 'mounts');
				}
				for (const { kind, name, optional } of referencesOf(spec)) {
					if (optional) link(node.id, idOf(kind, node.namespace, name), 'mounts');
					else linkNamed(node.id, kind, node.namespace, name, 'mounts');
				}
				break;
			}
		}
	}

	// --- pruning ------------------------------------------------------------
	//
	// Done after every edge is known, because "nothing points at it" is only
	// answerable once they all are.
	const degree = new Map<string, number>();
	for (const edge of edges) {
		degree.set(edge.source, (degree.get(edge.source) ?? 0) + 1);
		degree.set(edge.target, (degree.get(edge.target) ?? 0) + 1);
	}

	/** What the objects in scope come from, however far away it lives. */
	const above = new Set<string>();
	if (scope) {
		const inScope = nodes.filter((n) => n.namespace === scope).map((n) => n.id);
		climb(adjacency(edges, 'target'), inScope, above);
	}

	const wanted = nodes.filter((node) => {
		if (node.id === rootId) return true;
		if (scope && node.namespace && node.namespace !== scope) return above.has(node.id);
		return !(DEPENDENCY_KINDS.has(node.kind) && !degree.get(node.id));
	});
	const ids = new Set(wanted.map((n) => n.id));

	const {
		nodes: drawn,
		edges: lines,
		omitted
	} = capped(
		wanted,
		edges.filter((e) => ids.has(e.source) && ids.has(e.target)),
		limit,
		rootId
	);

	// --- grouping ------------------------------------------------------------
	const groups: GraphGroup[] = [];
	const byGroupId = new Map<string, GraphGroup>();

	if (groupBy !== 'none') {
		for (const node of drawn) {
			// Only what is actually scheduled goes in a machine's frame. A Secret
			// has no machine, and inventing one for it would be a lie drawn to
			// scale — those simply stay outside the boxes.
			const key =
				groupBy === 'namespace'
					? node.namespace
					: (node.object.spec?.nodeName as string | undefined);

			if (!key) continue;

			const id = `group/${groupBy}/${key}`;
			node.group = id;

			if (!byGroupId.has(id)) {
				const kind = groupBy === 'namespace' ? 'Namespace' : 'Node';
				const object = containers.get(`${kind}/${key}`);
				const group: GraphGroup = {
					id,
					label: key,
					kind,
					object,
					health: object ? healthOf(object) : undefined
				};
				byGroupId.set(id, group);
				groups.push(group);
			}
		}
	}

	return { nodes: drawn, edges: lines, groups, omitted, retired };
}

/** Links that say where an object comes from, as opposed to who uses it. */
const ORIGIN = new Set<Relation>(['owns', 'binds']);

/**
 * The subgraph around one object: what it came from, and what it leads to.
 *
 * Both directions, because neither alone answers the question being asked. A
 * pod's story starts at the commit Flux applied it from and ends at the volume
 * it cannot mount, and cutting either end leaves the interesting half out.
 *
 * Up goes all the way; down fans out, so it stops after `depth` hops, and at a
 * Kustomization met on the way, which is a chain of its own. Whatever was
 * reached going down then brings what made it: the ExternalSecret behind a
 * mounted Secret, the Deployment behind a pod a Service selects.
 *
 * @param limit nodes drawn at most. One Kustomization can apply a hundred
 *   objects.
 */
export function chainAround(
	graph: Graph,
	rootId: string,
	{ depth = 3, limit = 400 }: { depth?: number; limit?: number } = {}
): Graph {
	const byId = new Map(graph.nodes.map((n) => [n.id, n]));
	if (!byId.has(rootId)) return { nodes: [], edges: [], groups: [], omitted: 0, retired: 0 };

	const out = adjacency(graph.edges, 'source');
	const inbound = adjacency(graph.edges, 'target');

	const below = new Set<string>([rootId]);
	let frontier = [rootId];
	for (let hop = 0; hop < depth && frontier.length; hop++) {
		const next: string[] = [];
		for (const id of frontier) {
			if (id !== rootId && byId.get(id)?.kind === 'Kustomization') continue;
			for (const { target } of out.get(id) ?? []) {
				if (below.has(target)) continue;
				below.add(target);
				next.push(target);
			}
		}
		frontier = next;
	}

	const keep = new Set(below);
	climb(inbound, [rootId], keep);
	climb(inbound, below, keep, ORIGIN);

	const { nodes, edges, omitted } = capped(
		graph.nodes.filter((n) => keep.has(n.id)),
		graph.edges.filter((e) => keep.has(e.source) && keep.has(e.target)),
		limit,
		rootId
	);
	const used = new Set(nodes.map((n) => n.group));

	return {
		nodes,
		edges,
		groups: graph.groups.filter((g) => used.has(g.id)),
		omitted,
		retired: 0
	};
}
