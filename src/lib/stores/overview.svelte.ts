import { coverageOf, isRefusal, type Coverage, type ProbeOutcome } from '$lib/kube/coverage';
import { healthOf, type Health } from '$lib/kube/health';
import { findResource, gvrOf } from '$lib/kube/discovery';
import { quantity } from '$lib/kube/format';
import type { KubeTransport } from '$lib/kube/transport';
import { Sweep } from '$lib/kube/sweep';
import { KubeError, type GVR, type KubeObject, type ListResult } from '$lib/kube/types';
import type { AppState } from './app.svelte';

export type Finding = {
	key: string;
	kind: string;
	name: string;
	namespace?: string;
	gvr: GVR;
	health: Health;
};

/**
 * Capacity of one node.
 *
 * `used` is absent when metrics-server is not installed — a very common case in
 * a homelab. The view then falls back to requests, and says which of the two it
 * is showing rather than passing one off as the other.
 */
/**
 * How long a node's disk usage is kept. Each kubelet answers with a hundred
 * kilobytes for this one figure, and a disk does not fill in half a minute.
 */
const DISK_MS = 5 * 60_000;

/** Beyond this many nodes, probing each kubelet costs more than it tells. */
const MAX_DISK_PROBES = 50;

export type NodeCapacity = {
	name: string;
	ready: boolean;
	roles: string[];
	cpu: { used?: number; requested: number; allocatable: number };
	memory: { used?: number; requested: number; allocatable: number };
	pods: { running: number; allocatable: number };
	/** Node filesystem. `used` needs the kubelet, which RBAC may not allow. */
	disk: { used?: number; capacity: number };
};

export type ClusterCapacity = {
	nodes: NodeCapacity[];
	cpu: { used?: number; requested: number; allocatable: number };
	memory: { used?: number; requested: number; allocatable: number };
	pods: { running: number; allocatable: number };
	/** Sum of the capacity of bound PersistentVolumeClaims. */
	storage: { bound: number; claims: number; pending: number };
	/** Node filesystems, summed. */
	disk: { used?: number; capacity: number };
	metricsAvailable: boolean;
	diskAvailable: boolean;
};

export type WarningEvent = {
	key: string;
	reason: string;
	message: string;
	object: string;
	namespace?: string;
	at: string;
	count: number;
	/**
	 * What the event is about, kept structured rather than as the display
	 * string: a warning is only useful if you can get to the thing it warns
	 * about, and `Pod/foo` cannot be turned back into a route.
	 */
	involved: { kind?: string; name?: string; namespace?: string; apiVersion?: string };
};

/**
 * Resources swept for the home screen.
 *
 * Those that do not exist in the cluster are skipped silently: a cluster
 * without Flux should see no error, just one section fewer. `limit` bounds the
 * cost: on the "what's wrong" screen, a hundred failing resources is already
 * well past the point where anyone stops reading.
 */
/**
 * What the overview looks at, by group and plural name — never by version.
 *
 * The index keeps each group's preferred version, so pinning one here means a
 * probe that matches nothing the day the cluster moves on. And a probe that
 * matches nothing reports no problem, which reads exactly like everything
 * being fine.
 */
const PROBES: Array<{ group: string; resource: string; limit: number }> = [
	{ group: '', resource: 'pods', limit: 1000 },
	{ group: '', resource: 'nodes', limit: 100 },
	{ group: '', resource: 'persistentvolumeclaims', limit: 200 },
	{ group: 'apps', resource: 'deployments', limit: 300 },
	{ group: 'apps', resource: 'statefulsets', limit: 200 },
	{ group: 'apps', resource: 'daemonsets', limit: 200 },
	{ group: 'batch', resource: 'jobs', limit: 200 },
	{ group: 'kustomize.toolkit.fluxcd.io', resource: 'kustomizations', limit: 200 },
	{ group: 'helm.toolkit.fluxcd.io', resource: 'helmreleases', limit: 200 },
	{ group: 'source.toolkit.fluxcd.io', resource: 'gitrepositories', limit: 100 },
	{ group: 'source.toolkit.fluxcd.io', resource: 'helmrepositories', limit: 100 },
	{ group: 'source.toolkit.fluxcd.io', resource: 'ocirepositories', limit: 100 },
	{ group: 'cert-manager.io', resource: 'certificates', limit: 100 },
	{ group: 'external-secrets.io', resource: 'externalsecrets', limit: 200 }
];

const SEVERITY: Record<Health['tone'], number> = {
	error: 4,
	warn: 3,
	progressing: 2,
	unknown: 1,
	ok: 0
};

/**
 * The home screen.
 *
 * You reach for your phone because something is wrong — not to browse a list
 * of pods. So this view answers a single question: what is broken right now,
 * across every namespace.
 *
 * It polls rather than watches: a dozen concurrent watches are expensive for
 * the apiserver and for the battery, for a view people look at for thirty
 * seconds. Freshness is shown explicitly. After the first sweep it only asks
 * for what changed: see `sweep.ts`.
 */
export class Overview {
	findings = $state<Finding[]>([]);
	events = $state<WarningEvent[]>([]);
	capacity = $state<ClusterCapacity | undefined>(undefined);
	loading = $state(false);
	error = $state<string | undefined>(undefined);
	lastLoadedAt = $state(0);
	/** Resources probed successfully, to tell "nothing to report" from "nothing read". */
	probed = $state(0);
	/**
	 * What each probe of the last sweep came back with. A refused probe adds no
	 * finding, exactly like a clean one: without this, a user the apiserver
	 * refuses everything reads "0 failing, all clear".
	 */
	coverage = $state<Coverage | undefined>(undefined);

	#app: AppState;
	#transport: KubeTransport;
	#inflight: AbortController | undefined;
	#sweep: Sweep;
	#epoch: number;
	#namespace: string;
	#disks = new Map<string, { used: number; capacity: number; at: number }>();

	constructor(app: AppState) {
		this.#app = app;
		this.#transport = app.transport;
		this.#sweep = new Sweep(app.transport);
		this.#epoch = app.epoch;
		this.#namespace = app.namespace;
	}

	/** @param again read everything anew, instead of what changed since the last sweep */
	async refresh(again = false): Promise<void> {
		this.#inflight?.abort();
		const moved = this.#epoch !== this.#app.epoch;
		if (again || moved) {
			this.#epoch = this.#app.epoch;
			this.#sweep.reset();
			this.#disks.clear();
		}
		// What is on screen is about the scope it was read in. Were the new one not
		// to answer, the failures of the old one would stay, under its name.
		if (moved || this.#namespace !== this.#app.namespace) {
			this.#namespace = this.#app.namespace;
			this.findings = [];
			this.events = [];
			this.capacity = undefined;
			this.coverage = undefined;
			this.probed = 0;
			this.lastLoadedAt = 0;
		}
		const controller = new AbortController();
		this.#inflight = controller;

		this.loading = true;
		this.error = undefined;

		try {
			const index = await this.#app.ensureDiscovery();
			const namespace = this.#app.namespace || undefined;

			const targets = PROBES.map((p) => ({
				...p,
				resource: findResource(index, p.group, p.resource)
			})).filter((p) => p.resource);

			const results = await Promise.allSettled(
				targets.map(async (target) => {
					const gvr = gvrOf(target.resource!);
					const { items, left } = await this.#sweep.read(
						gvr,
						{
							limit: target.limit,
							namespace: target.resource!.namespaced ? namespace : undefined
						},
						controller.signal
					);
					return { gvr, kind: target.resource!.kind, items, left };
				})
			);

			if (controller.signal.aborted) return;

			const findings: Finding[] = [];
			const raw = new Map<string, KubeObject[]>();
			let probed = 0;
			const outcomes: ProbeOutcome[] = results.map((result, i) => {
				const resource = targets[i].resource!.resource;
				if (result.status === 'fulfilled') {
					const { items, left } = result.value;
					return left
						? { resource, status: 'truncated', read: items.length, left }
						: { resource, status: 'read' };
				}
				const reason: unknown = result.reason;
				const message = reason instanceof Error ? reason.message : String(reason);
				return isRefusal(reason instanceof KubeError ? reason.code : undefined)
					? { resource, status: 'refused', message }
					: { resource, status: 'failed', message };
			});

			for (const result of results) {
				if (result.status !== 'fulfilled') continue;
				probed++;
				// The capacity view is built from the very lists the health sweep
				// already fetched: nodes, pods and claims are not asked for twice.
				raw.set(result.value.gvr.resource, result.value.items);
				for (const object of result.value.items) {
					// Items inside a List carry no `kind` of their own — the kind is on
					// the List. Without stamping it back, every per-type health rule is
					// skipped and the generic condition reader takes over: a completed
					// Job pod, whose Ready condition is False/PodCompleted, then reads
					// as a failure.
					const kind = object.kind ?? result.value.kind;
					const health = healthOf(kind === object.kind ? object : { ...object, kind });
					// Rollouts in flight are kept too: the home screen counts them, and a
					// count of zero has to mean "none moving", not "not looked at".
					if (health.tone !== 'error' && health.tone !== 'warn' && health.tone !== 'progressing')
						continue;
					findings.push({
						key: `${result.value.gvr.resource}/${object.metadata.namespace ?? ''}/${object.metadata.name}`,
						kind,
						name: object.metadata.name,
						namespace: object.metadata.namespace,
						gvr: result.value.gvr,
						health
					});
				}
			}

			findings.sort(
				(a, b) =>
					SEVERITY[b.health.tone] - SEVERITY[a.health.tone] ||
					a.kind.localeCompare(b.kind) ||
					a.name.localeCompare(b.name)
			);

			this.findings = findings;
			this.probed = probed;
			this.coverage = coverageOf(outcomes);
			const [capacity, events] = await Promise.all([
				this.#capacity(raw, controller.signal),
				this.#warningEvents(namespace, controller.signal)
			]);
			if (controller.signal.aborted) return;
			this.capacity = capacity;
			this.events = events;
			this.lastLoadedAt = Date.now();
		} catch (e) {
			if (!controller.signal.aborted) {
				this.error = e instanceof Error ? e.message : String(e);
			}
		} finally {
			if (this.#inflight === controller) {
				this.#inflight = undefined;
				this.loading = false;
			}
		}
	}

	stop(): void {
		this.#inflight?.abort();
		this.#inflight = undefined;
	}

	/**
	 * Cluster capacity, from the node objects plus — when metrics-server is
	 * there — live usage. Requests are computed from the pod specs we already
	 * have, so the panel still says something useful without metrics-server.
	 */
	async #capacity(
		raw: Map<string, KubeObject[]>,
		signal: AbortSignal
	): Promise<ClusterCapacity | undefined> {
		const nodes = raw.get('nodes');
		if (!nodes?.length) return undefined;

		const [usage, disks] = await Promise.all([
			this.#nodeMetrics(signal),
			this.#nodeDisks(nodes, signal)
		]);
		const pods = raw.get('pods') ?? [];

		// Requests per node, and the pod count that goes with them. A pod that is
		// not scheduled yet consumes nothing on any node, hence the nodeName test.
		const requests = new Map<string, { cpu: number; memory: number; pods: number }>();
		for (const pod of pods) {
			const node: string | undefined = pod.spec?.nodeName;
			if (!node) continue;
			const phase: string = pod.status?.phase ?? '';
			if (phase === 'Succeeded' || phase === 'Failed') continue;

			const entry = requests.get(node) ?? { cpu: 0, memory: 0, pods: 0 };
			entry.pods += 1;
			// Init containers run before the others, so the pod reserves the max of
			// the two rather than their sum — the same rule the scheduler applies.
			const containers = (pod.spec?.containers ?? []) as Array<{
				resources?: { requests?: { cpu?: string; memory?: string } };
			}>;
			const inits = (pod.spec?.initContainers ?? []) as typeof containers;
			const sum = (list: typeof containers, key: 'cpu' | 'memory') =>
				list.reduce((n, c) => n + quantity(c.resources?.requests?.[key]), 0);
			const max = (list: typeof containers, key: 'cpu' | 'memory') =>
				list.reduce((n, c) => Math.max(n, quantity(c.resources?.requests?.[key])), 0);

			entry.cpu += Math.max(sum(containers, 'cpu'), max(inits, 'cpu'));
			entry.memory += Math.max(sum(containers, 'memory'), max(inits, 'memory'));
			requests.set(node, entry);
		}

		const perNode: NodeCapacity[] = nodes.map((node) => {
			const name = node.metadata.name;
			const allocatable = node.status?.allocatable ?? node.status?.capacity ?? {};
			const req = requests.get(name) ?? { cpu: 0, memory: 0, pods: 0 };
			const used = usage.get(name);
			const conditions = (node.status?.conditions ?? []) as Array<{
				type: string;
				status: string;
			}>;

			return {
				name,
				ready: conditions.some((c) => c.type === 'Ready' && c.status === 'True'),
				roles: Object.keys(node.metadata.labels ?? {})
					.filter((l) => l.startsWith('node-role.kubernetes.io/'))
					.map((l) => l.slice('node-role.kubernetes.io/'.length))
					.filter(Boolean),
				cpu: { used: used?.cpu, requested: req.cpu, allocatable: quantity(allocatable.cpu) },
				memory: {
					used: used?.memory,
					requested: req.memory,
					allocatable: quantity(allocatable.memory)
				},
				pods: { running: req.pods, allocatable: quantity(allocatable.pods) },
				disk: disks.get(name) ?? {
					// No kubelet answer: the node still declares what it has, which is
					// half the story — capacity without usage.
					capacity: quantity(
						(node.status?.capacity ?? {})['ephemeral-storage'] as string | undefined
					)
				}
			};
		});
		perNode.sort((a, b) => a.name.localeCompare(b.name));

		const total = (pick: (n: NodeCapacity) => number) => perNode.reduce((s, n) => s + pick(n), 0);
		const metricsAvailable = usage.size > 0;
		const diskAvailable = disks.size > 0;

		const claims = raw.get('persistentvolumeclaims') ?? [];
		const bound = claims.filter((c) => c.status?.phase === 'Bound');

		return {
			nodes: perNode,
			cpu: {
				used: metricsAvailable ? total((n) => n.cpu.used ?? 0) : undefined,
				requested: total((n) => n.cpu.requested),
				allocatable: total((n) => n.cpu.allocatable)
			},
			memory: {
				used: metricsAvailable ? total((n) => n.memory.used ?? 0) : undefined,
				requested: total((n) => n.memory.requested),
				allocatable: total((n) => n.memory.allocatable)
			},
			pods: {
				running: total((n) => n.pods.running),
				allocatable: total((n) => n.pods.allocatable)
			},
			storage: {
				bound: bound.reduce((s, c) => s + quantity(c.status?.capacity?.storage), 0),
				claims: claims.length,
				pending: claims.length - bound.length
			},
			disk: {
				used: diskAvailable ? total((n) => n.disk.used ?? 0) : undefined,
				capacity: total((n) => n.disk.capacity)
			},
			metricsAvailable,
			diskAvailable
		};
	}

	/**
	 * Live node usage from metrics.k8s.io. Absent on a cluster without
	 * metrics-server, which is not an error — the panel falls back to requests.
	 */
	async #nodeMetrics(signal: AbortSignal): Promise<Map<string, { cpu: number; memory: number }>> {
		const out = new Map<string, { cpu: number; memory: number }>();
		const resource = findResource(this.#app.discovery!, 'metrics.k8s.io', 'nodes');
		if (!resource) return out;

		try {
			const list = (await this.#transport.list(
				gvrOf(resource),
				{ format: 'object' },
				signal
			)) as ListResult;
			for (const item of list.items) {
				out.set(item.metadata.name, {
					cpu: quantity(item.usage?.cpu),
					memory: quantity(item.usage?.memory)
				});
			}
		} catch {
			// metrics-server present in discovery but not answering: same outcome
			// as not having it at all.
		}
		return out;
	}

	/**
	 * Node filesystem usage, from each kubelet's stats summary.
	 *
	 * Neither the Node object nor metrics-server reports disk *usage*: the Node
	 * only declares `ephemeral-storage` capacity, and metrics.k8s.io covers CPU
	 * and memory alone. The kubelet is the only source, reached through the
	 * `nodes/proxy` subresource — which is privileged, so a user whose RBAC
	 * stops short simply gets capacity without usage rather than an error.
	 */
	async #nodeDisks(
		nodes: KubeObject[],
		signal: AbortSignal
	): Promise<Map<string, { used: number; capacity: number }>> {
		const out = new Map<string, { used: number; capacity: number }>();

		// One request per node. Fine for a handful, wasteful for hundreds — past
		// that the panel falls back to declared capacity.
		if (nodes.length > MAX_DISK_PROBES) return out;

		await Promise.allSettled(
			nodes.map(async (node) => {
				const name = node.metadata.name;
				const known = this.#disks.get(name);
				if (known && Date.now() - known.at < DISK_MS) return void out.set(name, known);
				const summary = (await this.#transport.raw(
					`api/v1/nodes/${name}/proxy/stats/summary`,
					signal
				)) as { node?: { fs?: { capacityBytes?: number; usedBytes?: number } } };

				const fs = summary?.node?.fs;
				if (fs?.capacityBytes === undefined || fs.usedBytes === undefined) return;
				const read = { used: fs.usedBytes, capacity: fs.capacityBytes, at: Date.now() };
				this.#disks.set(name, read);
				out.set(name, read);
			})
		);

		return signal.aborted ? new Map() : out;
	}

	async #warningEvents(
		namespace: string | undefined,
		signal: AbortSignal
	): Promise<WarningEvent[]> {
		const resource = this.#app.discovery?.byKey['/v1/events'];
		if (!resource) return [];

		try {
			const list = (await this.#transport.list(
				gvrOf(resource),
				{ format: 'object', namespace, fieldSelector: 'type=Warning', limit: 100 },
				signal
			)) as ListResult;

			return (
				list.items
					.map((e): WarningEvent => {
						const at =
							e.series?.lastObservedTime ??
							e.lastTimestamp ??
							e.eventTime ??
							e.metadata.creationTimestamp ??
							'';
						const involved = e.involvedObject ?? {};
						return {
							key: e.metadata.uid ?? `${e.metadata.namespace}/${e.metadata.name}`,
							reason: e.reason ?? 'Warning',
							message: e.message ?? '',
							object: `${involved.kind ?? '?'}/${involved.name ?? '?'}`,
							namespace: e.metadata.namespace,
							at,
							count: e.count ?? e.series?.count ?? 1,
							involved: {
								kind: involved.kind,
								name: involved.name,
								namespace: involved.namespace ?? e.metadata.namespace,
								apiVersion: involved.apiVersion
							}
						};
					})
					// The apiserver does not sort events: without this, warnings
					// from three days ago show up at the top of the list.
					.sort((a, b) => Date.parse(b.at || '0') - Date.parse(a.at || '0'))
					.slice(0, 25)
			);
		} catch {
			return [];
		}
	}
}
