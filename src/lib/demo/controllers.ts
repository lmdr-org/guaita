import { quantity } from '$lib/kube/format';
import { podRequests } from '$lib/kube/resources';
import type { KubeObject } from '$lib/kube/types';
import { fraction, hash, stamp, suffix } from './random';
import type { Store } from './store';

/**
 * What makes the demo a cluster and not a set of screenshots.
 *
 * Each fault is a *cause* written in a manifest — a limit too low, a tag that
 * was never pushed, a key misspelt — and these loops derive the symptom from
 * it, the way the real controllers do. Correct the cause from the app and the
 * symptom goes, for the same reason it would on a real cluster.
 *
 * Simplified where nobody would see it, faithful where someone reads it: the
 * reasons, the messages and the order things happen in are Kubernetes' own.
 */

/** What the outside world knows: registries, the vault, the DNS. */
export type Facts = {
	images: Record<string, ImageFact>;
	/** Remote secret path → the properties it holds. */
	vault: Record<string, string[]>;
	/** Hosts that resolve. A certificate for any other cannot be issued. */
	dns: string[];
	/** Chart name → value paths its schema wants as integers, and what it deploys. */
	charts: Record<string, { integers: string[]; deployment?: string }>;
	/** `namespace/workload` → nodes its first pods land on. */
	placement: Record<string, string[]>;
	/** Pods that were already failing when the visitor arrived. */
	pastRestarts: Record<string, number>;
};

export type ImageFact = {
	tags: string[];
	/** Cores and MiB one container settles at once running. */
	cpu: number;
	memory: number;
	/** Seconds from start to ready — or to completion, in a Job. */
	boot: number;
};

type Container = {
	name: string;
	image: string;
	env?: Array<{
		name: string;
		valueFrom?: {
			secretKeyRef?: { name: string; key: string };
			configMapKeyRef?: { name: string; key: string };
		};
	}>;
	resources?: { limits?: { memory?: string } };
};

type Run = {
	startedAt: number;
	restarts: number;
	exit?: { at: number; code: number; reason: string };
	retryAt?: number;
};

type Condition = {
	type: string;
	status: string;
	reason?: string;
	message?: string;
	lastTransitionTime?: string;
};

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const GRACE = 3 * SECOND;
const PRESSURE = 0.9;
const MI = 1024 ** 2;

const born = (o: KubeObject) => Date.parse(o.metadata.creationTimestamp ?? '');
const leaving = (o: KubeObject) => !!o.metadata.deletionTimestamp;
const finished = (pod: KubeObject) => ['Succeeded', 'Failed'].includes(pod.status?.phase);
const readyOf = (o: KubeObject) =>
	(o.status?.conditions as Condition[] | undefined)?.find((c) => c.type === 'Ready');
export const isReady = (o: KubeObject) => !leaving(o) && readyOf(o)?.status === 'True';

export const splitImage = (image: string): [string, string] => {
	const at = image.lastIndexOf(':');
	return at > image.lastIndexOf('/')
		? [image.slice(0, at), image.slice(at + 1)]
		: [image, 'latest'];
};

/** Sets conditions while keeping the transition time of those that did not move. */
function conditions(previous: Condition[] | undefined, next: Condition[], at: number): Condition[] {
	return next.map((c) => {
		const before = previous?.find((p) => p.type === c.type);
		return {
			...c,
			lastTransitionTime:
				before?.status === c.status && before.lastTransitionTime
					? before.lastTransitionTime
					: stamp(at)
		};
	});
}

export class Controllers {
	#store: Store;
	#facts: Facts;
	#runs = new Map<string, Run>();
	#pending = new Map<string, number>();
	#minute = 0;
	#ticks = 0;
	/** While the past is being laid down, new pods are as old as their owner. */
	seeding = true;

	constructor(store: Store, facts: Facts) {
		this.#store = store;
		this.#facts = facts;
	}

	tick(): void {
		this.#cronJobs();
		this.#jobs();
		this.#deployments();
		this.#replicaSets();
		this.#statefulSets();
		this.#daemonSets();
		this.#claims();
		this.#externalSecrets();
		this.#certificates();
		for (const pod of this.#store.list('/pods')) this.#pod(pod);
		this.#nodes();
		this.#sources();
		// Flux judges what it applied once it had time to start, not before.
		if (++this.#ticks > 3) {
			this.#helmReleases();
			this.#kustomizations();
		}
		this.#collect();
	}

	/* ------------------------------------------------------------- pods */

	imageOf(container: { image: string }): ImageFact | undefined {
		const [repository, tag] = splitImage(container.image);
		const fact = this.#facts.images[repository];
		return fact?.tags.includes(tag) ? fact : undefined;
	}

	/** Live usage of one container, as metrics-server would report it. */
	usage(
		pod: KubeObject,
		container: { name: string; image: string }
	): {
		cpu: number;
		memory: number;
	} {
		const fact = this.imageOf(container);
		const status = (pod.status?.containerStatuses ?? []).find(
			(c: { name: string }) => c.name === container.name
		);
		if (!fact || !status?.state?.running) return { cpu: 0, memory: 0 };
		// Fifteen-second steps: the cadence metrics-server recomputes at.
		const slot = Math.floor(this.#store.now() / (15 * SECOND));
		const wave = fraction(`${pod.metadata.uid}/${container.name}/${slot}`);
		return { cpu: fact.cpu * (0.7 + 0.6 * wave), memory: fact.memory * MI * (0.96 + 0.06 * wave) };
	}

	#missingReference(pod: KubeObject, container: Container): string | undefined {
		const namespace = pod.metadata.namespace;
		for (const { valueFrom } of container.env ?? []) {
			for (const [kind, ref] of [
				['Secret', valueFrom?.secretKeyRef],
				['ConfigMap', valueFrom?.configMapKeyRef]
			] as const) {
				if (!ref) continue;
				const plural = `/${kind.toLowerCase()}s`;
				const found = this.#store.get(plural, namespace, ref.name);
				if (!found) return `${kind.toLowerCase()} "${ref.name}" not found`;
				if (!(ref.key in (found.data ?? {}))) {
					return `couldn't find key ${ref.key} in ${kind} ${namespace}/${ref.name}`;
				}
			}
		}
	}

	#pod(pod: KubeObject): void {
		const now = this.#store.now();
		if (leaving(pod)) {
			if (now >= Date.parse(pod.metadata.deletionTimestamp!) + GRACE) {
				this.#store.remove('/pods', pod);
				this.#runs.delete(pod.metadata.uid!);
			}
			return;
		}
		if (finished(pod)) return;
		if (!pod.spec?.nodeName) return this.#schedule(pod);

		const run = this.#runOf(pod);
		const job = pod.metadata.ownerReferences?.[0]?.kind === 'Job';
		const statuses = (pod.spec.containers as Container[]).map((container) =>
			this.#container(pod, container, run, now, job)
		);
		const allReady = statuses.every((s) => s.ready);
		const done = job && statuses.every((s) => 'terminated' in s.state);
		const started = statuses.some((s) => 'running' in s.state || run.exit);

		this.#store.update('/pods', pod, (draft) => {
			const waitingOn = `containers with unready status: [${statuses
				.filter((s) => !s.ready)
				.map((s) => s.name)
				.join(' ')}]`;
			const ready: Condition = done
				? { type: 'Ready', status: 'False', reason: 'PodCompleted' }
				: allReady
					? { type: 'Ready', status: 'True' }
					: { type: 'Ready', status: 'False', reason: 'ContainersNotReady', message: waitingOn };
			draft.status = {
				phase: done ? 'Succeeded' : started ? 'Running' : 'Pending',
				conditions: conditions(
					draft.status?.conditions,
					[
						{ type: 'PodScheduled', status: 'True' },
						{ type: 'Initialized', status: 'True' },
						{ ...ready, type: 'ContainersReady' },
						ready
					],
					now
				),
				hostIP: this.#store.get('/nodes', undefined, pod.spec.nodeName)?.status?.addresses?.[0]
					?.address,
				podIP: draft.status?.podIP ?? this.#address(pod),
				startTime: draft.status?.startTime ?? stamp(run.startedAt),
				containerStatuses: statuses,
				qosClass: 'Burstable'
			};
		});
	}

	#runOf(pod: KubeObject): Run {
		const known = this.#runs.get(pod.metadata.uid!);
		if (known) return known;
		const now = this.#store.now();
		const run: Run = { startedAt: this.seeding ? born(pod) + 2 * SECOND : now, restarts: 0 };
		const owner = pod.metadata.labels?.['app.kubernetes.io/name'];
		const past = this.seeding && this.#facts.pastRestarts[`${pod.metadata.namespace}/${owner}`];
		if (past) run.restarts = past;
		this.#runs.set(pod.metadata.uid!, run);
		return run;
	}

	#container(pod: KubeObject, container: Container, run: Run, now: number, job: boolean) {
		const fact = this.imageOf(container);
		const base = {
			name: container.name,
			image: container.image,
			ready: false,
			restartCount: run.restarts
		};
		const waiting = (reason: string, message?: string) => ({
			...base,
			state: { waiting: { reason, ...(message ? { message } : {}) } }
		});

		if (!fact) {
			const why = `failed to pull and unpack image "${container.image}": failed to resolve reference "${container.image}": ${container.image}: not found`;
			this.#event(
				pod,
				'Warning',
				'Failed',
				`Failed to pull image "${container.image}": rpc error: code = NotFound desc = ${why}`,
				'kubelet'
			);
			return waiting(
				'ImagePullBackOff',
				`Back-off pulling image "${container.image}": ErrImagePull: rpc error: code = NotFound desc = ${why}`
			);
		}

		const missing = this.#missingReference(pod, container);
		if (missing) {
			this.#event(pod, 'Warning', 'Failed', `Error: ${missing}`, 'kubelet');
			return waiting('CreateContainerConfigError', missing);
		}

		if (now - run.startedAt < 2 * SECOND && !run.exit) return waiting('ContainerCreating');

		const limit = quantity(container.resources?.limits?.memory) / MI;
		if (limit > 0 && limit < fact.memory) return this.#oomKilled(pod, container, run, now, base);

		const startedAt = stamp(run.startedAt);
		const elapsed = (now - run.startedAt) / SECOND;
		if (job && elapsed >= fact.boot) {
			return {
				...base,
				state: {
					terminated: { exitCode: 0, reason: 'Completed', startedAt, finishedAt: stamp(now) }
				}
			};
		}
		return {
			...base,
			started: true,
			ready: !job && elapsed >= fact.boot,
			state: { running: { startedAt } },
			...(run.exit ? { lastState: { terminated: this.#terminated(run) } } : {})
		};
	}

	/**
	 * Runs, reaches its limit, is killed, waits, starts over. The wait is the
	 * kubelet's own: it doubles up to five minutes.
	 */
	#oomKilled(
		pod: KubeObject,
		container: Container,
		run: Run,
		now: number,
		base: { name: string; image: string; ready: boolean; restartCount: number }
	) {
		if (run.retryAt === undefined || now >= run.retryAt) {
			if (run.retryAt !== undefined || !run.exit) {
				if (run.exit || !this.seeding) run.restarts++;
				run.exit = { at: now, code: 137, reason: 'OOMKilled' };
			}
			run.retryAt = now + Math.min(300, 10 * 2 ** Math.min(run.restarts, 5)) * SECOND;
		}
		const wait = Math.min(300, 10 * 2 ** Math.min(run.restarts, 5));
		const text = `back-off ${wait >= 60 ? `${Math.floor(wait / 60)}m${wait % 60}s` : `${wait}s`} restarting failed container=${container.name} pod=${pod.metadata.name}_${pod.metadata.namespace}(${pod.metadata.uid})`;
		this.#event(
			pod,
			'Warning',
			'BackOff',
			`Back-off restarting failed container ${container.name} in pod ${pod.metadata.name}_${pod.metadata.namespace}(${pod.metadata.uid})`,
			'kubelet'
		);
		return {
			...base,
			restartCount: run.restarts,
			state: { waiting: { reason: 'CrashLoopBackOff', message: text } },
			lastState: { terminated: this.#terminated(run) }
		};
	}

	#terminated(run: Run) {
		return {
			exitCode: run.exit!.code,
			reason: run.exit!.reason,
			startedAt: stamp(run.exit!.at - 11 * SECOND),
			finishedAt: stamp(run.exit!.at)
		};
	}

	#address(pod: KubeObject): string {
		const nodes = this.#store.list('/nodes').map((n) => n.metadata.name);
		const node = Math.max(0, nodes.indexOf(pod.spec?.nodeName));
		return `10.244.${node}.${2 + (hash(pod.metadata.uid!) % 250)}`;
	}

	/* -------------------------------------------------------- scheduling */

	#schedule(pod: KubeObject): void {
		const nodes = this.#store.list('/nodes');
		const all = `0/${nodes.length} nodes are available`;
		const claims = (
			(pod.spec?.volumes ?? []) as Array<{ persistentVolumeClaim?: { claimName: string } }>
		)
			.map((v) => v.persistentVolumeClaim?.claimName)
			.filter((name): name is string => !!name);
		const unbound = claims.some(
			(name) =>
				this.#store.get('/persistentvolumeclaims', pod.metadata.namespace, name)?.status?.phase !==
				'Bound'
		);
		if (unbound) {
			return this.#unschedulable(
				pod,
				`${all}: pod has unbound immediate PersistentVolumeClaims. preemption: ${all}: ${nodes.length} Preemption is not helpful for scheduling.`
			);
		}

		const wants = podRequests(pod);
		const tolerates = JSON.stringify(pod.spec?.tolerations ?? []).includes('control-plane');
		const refusals = new Map<string, number>();
		const refuse = (why: string) => void refusals.set(why, (refusals.get(why) ?? 0) + 1);
		const candidates: Array<{ name: string; load: number }> = [];

		for (const node of nodes) {
			const taint = (node.spec?.taints ?? []).find(
				(t: { effect: string }) => t.effect === 'NoSchedule'
			);
			const used = this.#requested(node.metadata.name);
			const cpu = quantity(node.status?.allocatable?.cpu);
			const memory = quantity(node.status?.allocatable?.memory);
			const labels = node.metadata.labels ?? {};
			const misfit = Object.entries((pod.spec?.nodeSelector ?? {}) as Record<string, string>).some(
				([k, v]) => labels[k] !== v
			);
			if (node.spec?.unschedulable) refuse('node(s) were unschedulable');
			else if (taint && !tolerates) refuse(`node(s) had untolerated taint {${taint.key}: }`);
			else if (misfit) refuse("node(s) didn't match Pod's node affinity/selector");
			else if (used.cpu + wants.cpu > cpu) refuse('Insufficient cpu');
			else if (used.memory + wants.memory > memory) refuse('Insufficient memory');
			else
				candidates.push({ name: node.metadata.name, load: used.cpu / cpu + used.memory / memory });
		}

		if (!candidates.length) {
			const reasons = [...refusals].map(([why, n]) => `${n} ${why}`).join(', ');
			return this.#unschedulable(
				pod,
				`${all}: ${reasons}. preemption: ${all}: ${nodes.length} Preemption is not helpful for scheduling.`
			);
		}

		candidates.sort((a, b) => a.load - b.load || a.name.localeCompare(b.name));
		this.#place(pod, this.#preferred(pod) ?? candidates[0].name);
	}

	/** Where the first pods of a workload are laid down: the story needs them there. */
	#preferred(pod: KubeObject): string | undefined {
		if (!this.seeding) return undefined;
		const app = pod.metadata.labels?.['app.kubernetes.io/name'];
		const nodes = this.#facts.placement[`${pod.metadata.namespace}/${app}`];
		if (!nodes?.length) return undefined;
		const placed = this.#store
			.list('/pods', pod.metadata.namespace)
			.filter((p) => p.metadata.labels?.['app.kubernetes.io/name'] === app && p.spec?.nodeName);
		return nodes[placed.length % nodes.length];
	}

	#place(pod: KubeObject, node: string): void {
		this.#store.update('/pods', pod, (draft) => {
			draft.spec.nodeName = node;
		});
		const { namespace, name } = pod.metadata;
		if (!this.seeding) {
			this.#event(
				pod,
				'Normal',
				'Scheduled',
				`Successfully assigned ${namespace}/${name} to ${node}`,
				'default-scheduler'
			);
		}
	}

	#unschedulable(pod: KubeObject, message: string): void {
		this.#store.update('/pods', pod, (draft) => {
			draft.status = {
				phase: 'Pending',
				conditions: conditions(
					draft.status?.conditions,
					[{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message }],
					this.#store.now()
				),
				qosClass: 'Burstable'
			};
		});
		this.#event(pod, 'Warning', 'FailedScheduling', message, 'default-scheduler');
	}

	#requested(node: string): { cpu: number; memory: number } {
		const total = { cpu: 0, memory: 0 };
		for (const pod of this.#store.list('/pods')) {
			if (pod.spec?.nodeName !== node || finished(pod)) continue;
			const wants = podRequests(pod);
			total.cpu += wants.cpu;
			total.memory += wants.memory;
		}
		return total;
	}

	/* --------------------------------------------------------- workloads */

	#owned(kind: string, owner: KubeObject): KubeObject[] {
		return this.#store
			.list(kind, owner.metadata.namespace)
			.filter((o) => o.metadata.ownerReferences?.[0]?.uid === owner.metadata.uid);
	}

	#spawn(owner: KubeObject, name: string, labels: Record<string, string>): KubeObject {
		const template = owner.spec.template ?? owner.spec.jobTemplate?.spec?.template;
		// A pod laid down with the past is as old as the revision that made it.
		const at = this.seeding ? born(owner) + (hash(name) % 40) * SECOND : this.#store.now();
		return this.#store.put('/pods', {
			apiVersion: 'v1',
			kind: 'Pod',
			metadata: {
				name,
				namespace: owner.metadata.namespace,
				creationTimestamp: stamp(Math.min(at, this.#store.now())),
				labels: { ...template.metadata?.labels, ...labels },
				...(template.metadata?.annotations ? { annotations: template.metadata.annotations } : {}),
				ownerReferences: [
					{
						kind: owner.kind!,
						name: owner.metadata.name,
						uid: owner.metadata.uid!,
						controller: true
					}
				]
			},
			spec: structuredClone(template.spec),
			status: { phase: 'Pending' }
		});
	}

	/** True while a pod still uses the claim: the apiserver then waits. */
	#mounted(claim: KubeObject): boolean {
		return this.#store
			.list('/pods', claim.metadata.namespace)
			.some((pod) => JSON.stringify(pod.spec?.volumes ?? []).includes(`"${claim.metadata.name}"`));
	}

	/** Pods get a moment to stop, and claims wait for the last pod using them. */
	delete(kind: string, object: KubeObject): void {
		if (kind !== '/pods' && kind !== '/persistentvolumeclaims') {
			return this.#store.remove(kind, object);
		}
		this.#store.update(kind, object, (draft) => {
			draft.metadata.deletionTimestamp ??= stamp(this.#store.now());
		});
	}

	#deployments(): void {
		for (const deployment of this.#store.list('apps/deployments')) {
			const { namespace, name } = deployment.metadata;
			const revision = suffix(JSON.stringify(deployment.spec.template), 10);
			const sets = this.#owned('apps/replicasets', deployment);
			let current = sets.find((rs) => rs.metadata.labels?.['pod-template-hash'] === revision);
			const others = sets.filter((rs) => rs !== current);
			const desired: number = deployment.spec.replicas ?? 1;

			if (!current) {
				const template = structuredClone(deployment.spec.template);
				template.metadata.labels = { ...template.metadata.labels, 'pod-template-hash': revision };
				current = this.#store.put('apps/replicasets', {
					apiVersion: 'apps/v1',
					kind: 'ReplicaSet',
					metadata: {
						name: `${name}-${revision}`,
						namespace,
						labels: template.metadata.labels,
						// The first revision is as old as the Deployment; the next are new.
						...(this.seeding && !sets.length
							? { creationTimestamp: deployment.metadata.creationTimestamp }
							: {}),
						ownerReferences: [
							{ kind: 'Deployment', name, uid: deployment.metadata.uid!, controller: true }
						]
					},
					spec: {
						replicas: others.some((rs) => rs.spec.replicas) ? 0 : desired,
						selector: { matchLabels: template.metadata.labels },
						template
					},
					status: {}
				});
			}

			this.#roll(current, others, desired);

			const pods = [current, ...others].map((rs) => this.#livePods(rs));
			const all = pods.flat();
			const ready = all.filter(isReady).length;
			const settled = ready === desired && pods[0].length === desired && all.length === desired;
			const available = ready >= Math.max(1, desired);
			this.#store.update('apps/deployments', deployment, (draft) => {
				draft.status = {
					observedGeneration: draft.metadata.generation ?? 1,
					replicas: all.length,
					updatedReplicas: pods[0].length,
					readyReplicas: ready,
					availableReplicas: ready,
					unavailableReplicas: Math.max(0, all.length - ready),
					conditions: conditions(
						draft.status?.conditions,
						[
							{
								type: 'Available',
								status: available ? 'True' : 'False',
								reason: available ? 'MinimumReplicasAvailable' : 'MinimumReplicasUnavailable',
								message: available
									? 'Deployment has minimum availability.'
									: 'Deployment does not have minimum availability.'
							},
							{
								type: 'Progressing',
								status: 'True',
								reason: settled ? 'NewReplicaSetAvailable' : 'ReplicaSetUpdated',
								message: `ReplicaSet "${current!.metadata.name}" ${settled ? 'has successfully progressed' : 'is progressing'}.`
							}
						],
						this.#store.now()
					)
				};
			});
		}
	}

	/** One extra pod at a time, and never fewer ready than asked for. */
	#roll(current: KubeObject, others: KubeObject[], desired: number): void {
		const resize = (rs: KubeObject, replicas: number) =>
			this.#store.update('apps/replicasets', rs, (draft) => {
				draft.spec.replicas = replicas;
			});
		const olds = others.filter((rs) => rs.spec.replicas > 0);
		if (!olds.length) return void resize(current, desired);

		const size: number = current.spec.replicas;
		const total = size + olds.reduce((n, rs) => n + rs.spec.replicas, 0);
		const readyNew = this.#livePods(current).filter(isReady).length;
		const readyOld = olds.flatMap((rs) => this.#livePods(rs)).filter(isReady).length;

		if (size > desired) resize(current, desired);
		else if (size < desired && total < desired + 1) resize(current, size + 1);

		let spare = total - desired - (size - readyNew);
		// Broken pods of an older revision go first: they serve nobody.
		for (const rs of [...olds].sort((a, b) => this.#broken(b) - this.#broken(a))) {
			if (spare <= 0) return;
			const broken = this.#broken(rs);
			const cut = Math.min(rs.spec.replicas, broken ? broken : 1, spare);
			if (!broken && readyNew + readyOld <= desired) return;
			resize(rs, rs.spec.replicas - cut);
			spare -= cut;
		}
	}

	#broken = (rs: KubeObject): number => this.#livePods(rs).filter((p) => !isReady(p)).length;
	#livePods = (owner: KubeObject): KubeObject[] =>
		this.#owned('/pods', owner).filter((p) => !leaving(p));

	#replicaSets(): void {
		for (const set of this.#store.list('apps/replicasets')) {
			const pods = this.#livePods(set);
			const desired: number = set.spec.replicas ?? 0;
			for (let i = pods.length; i < desired; i++) {
				const name = `${set.metadata.name}-${suffix(`${set.metadata.uid}/${this.#store.version}`, 5)}`;
				this.#spawn(set, name, {});
				if (!this.seeding) {
					this.#event(
						set,
						'Normal',
						'SuccessfulCreate',
						`Created pod: ${name}`,
						'replicaset-controller'
					);
				}
			}
			const surplus = [...pods].sort(
				(a, b) => Number(isReady(a)) - Number(isReady(b)) || born(b) - born(a)
			);
			for (const pod of surplus.slice(0, Math.max(0, pods.length - desired)))
				this.delete('/pods', pod);

			const live = this.#livePods(set);
			this.#store.update('apps/replicasets', set, (draft) => {
				const ready = live.filter(isReady).length;
				draft.status = { replicas: live.length, readyReplicas: ready, availableReplicas: ready };
			});
		}
	}

	/** Pods with a fixed name, replaced one at a time once the others are ready. */
	#fixedPods(owner: KubeObject, wanted: Array<{ name: string; node?: string }>): KubeObject[] {
		const revision = suffix(JSON.stringify(owner.spec.template), 10);
		const existing = this.#owned('/pods', owner);
		const names = new Set(wanted.map((w) => w.name));
		for (const pod of existing) if (!names.has(pod.metadata.name)) this.delete('/pods', pod);

		const live = existing.filter((p) => !leaving(p));
		for (const { name, node } of wanted) {
			if (existing.some((p) => p.metadata.name === name)) continue;
			const pod = this.#spawn(owner, name, { 'controller-revision-hash': revision });
			if (node) this.#place(pod, node);
		}
		const stale = live.filter((p) => p.metadata.labels?.['controller-revision-hash'] !== revision);
		if (stale.length && live.length === wanted.length) {
			const next = stale.find((p) => !isReady(p)) ?? stale.at(-1)!;
			if (live.every((p) => p === next || isReady(p))) this.delete('/pods', next);
		}
		return this.#livePods(owner);
	}

	#statefulSets(): void {
		for (const set of this.#store.list('apps/statefulsets')) {
			const desired: number = set.spec.replicas ?? 1;
			const pods = this.#fixedPods(
				set,
				Array.from({ length: desired }, (_, i) => ({ name: `${set.metadata.name}-${i}` }))
			);
			this.#store.update('apps/statefulsets', set, (draft) => {
				const ready = pods.filter(isReady).length;
				draft.status = {
					replicas: pods.length,
					readyReplicas: ready,
					updatedReplicas: pods.length
				};
			});
		}
	}

	#daemonSets(): void {
		const nodes = this.#store.list('/nodes').map((n) => n.metadata.name);
		for (const set of this.#store.list('apps/daemonsets')) {
			const pods = this.#fixedPods(
				set,
				nodes.map((node) => ({
					name: `${set.metadata.name}-${suffix(`${set.metadata.uid}/${node}`, 5)}`,
					node
				}))
			);
			this.#store.update('apps/daemonsets', set, (draft) => {
				const ready = pods.filter(isReady).length;
				draft.status = {
					desiredNumberScheduled: nodes.length,
					currentNumberScheduled: pods.length,
					updatedNumberScheduled: pods.length,
					numberReady: ready,
					numberAvailable: ready
				};
			});
		}
	}

	/* -------------------------------------------------------------- jobs */

	#cronJobs(): void {
		const minute = Math.floor(this.#store.now() / MINUTE);
		if (minute === this.#minute) return;
		const first = this.#minute === 0;
		this.#minute = minute;
		if (first) return;

		for (const cron of this.#store.list('batch/cronjobs')) {
			if (cron.spec?.suspend || !dueAt(cron.spec.schedule, minute)) continue;
			this.#store.put('batch/jobs', {
				apiVersion: 'batch/v1',
				kind: 'Job',
				metadata: {
					name: `${cron.metadata.name}-${minute}`,
					namespace: cron.metadata.namespace,
					labels: cron.metadata.labels,
					ownerReferences: [
						{ kind: 'CronJob', name: cron.metadata.name, uid: cron.metadata.uid!, controller: true }
					]
				},
				spec: { completions: 1, ...structuredClone(cron.spec.jobTemplate.spec) },
				status: {}
			});
			this.#store.update('batch/cronjobs', cron, (draft) => {
				draft.status = { ...draft.status, lastScheduleTime: stamp(minute * MINUTE) };
			});
			const done = this.#owned('batch/jobs', cron)
				.filter((j) => j.status?.succeeded)
				.sort((a, b) => born(b) - born(a));
			for (const old of done.slice(2)) this.#store.remove('batch/jobs', old);
		}
	}

	#jobs(): void {
		for (const job of this.#store.list('batch/jobs')) {
			if (job.status?.succeeded || job.status?.failed) continue;
			const pods = this.#owned('/pods', job);
			if (!pods.length) {
				this.#spawn(job, `${job.metadata.name}-${suffix(job.metadata.uid!, 5)}`, {
					'batch.kubernetes.io/job-name': job.metadata.name
				});
			}
			const succeeded = pods.some((p) => p.status?.phase === 'Succeeded');
			this.#store.update('batch/jobs', job, (draft) => {
				draft.status = {
					startTime: draft.status?.startTime ?? stamp(this.#store.now()),
					...(succeeded
						? {
								succeeded: 1,
								completionTime: stamp(this.#store.now()),
								conditions: [{ type: 'Complete', status: 'True' }]
							}
						: { active: 1 })
				};
			});
		}
	}

	/* ----------------------------------------------------------- storage */

	#claims(): void {
		const classes = this.#store.list('storage.k8s.io/storageclasses');
		const fallback = classes.find(
			(c) => c.metadata.annotations?.['storageclass.kubernetes.io/is-default-class'] === 'true'
		);
		for (const claim of this.#store.list('/persistentvolumeclaims')) {
			if (leaving(claim) && !this.#mounted(claim)) {
				this.#store.remove('/persistentvolumeclaims', claim);
				const volume = this.#store.get('/persistentvolumes', undefined, claim.spec.volumeName);
				if (volume) this.#store.remove('/persistentvolumes', volume);
				continue;
			}
			if (claim.status?.phase === 'Bound') continue;
			const wanted: string | undefined = claim.spec.storageClassName ?? fallback?.metadata.name;
			const storage = classes.find((c) => c.metadata.name === wanted);
			if (!storage) {
				this.#store.update('/persistentvolumeclaims', claim, (draft) => {
					draft.status = { phase: 'Pending' };
				});
				const [reason, message] = wanted
					? ['ProvisioningFailed', `storageclass.storage.k8s.io "${wanted}" not found`]
					: [
							'FailedBinding',
							'no persistent volumes available for this claim and no storage class is set'
						];
				this.#event(claim, 'Warning', reason, message, 'persistentvolume-controller');
				continue;
			}
			const volume = `pvc-${claim.metadata.uid}`;
			const capacity = { storage: claim.spec.resources.requests.storage };
			this.#store.put('/persistentvolumes', {
				apiVersion: 'v1',
				kind: 'PersistentVolume',
				metadata: {
					name: volume,
					...(this.seeding ? { creationTimestamp: claim.metadata.creationTimestamp } : {})
				},
				spec: {
					capacity,
					accessModes: claim.spec.accessModes,
					persistentVolumeReclaimPolicy: storage.reclaimPolicy,
					storageClassName: storage.metadata.name,
					claimRef: { namespace: claim.metadata.namespace, name: claim.metadata.name }
				},
				status: { phase: 'Bound' }
			});
			this.#store.update('/persistentvolumeclaims', claim, (draft) => {
				draft.spec.storageClassName = storage.metadata.name;
				draft.spec.volumeName = volume;
				draft.status = { phase: 'Bound', accessModes: claim.spec.accessModes, capacity };
			});
		}
	}

	/* -------------------------------------------- secrets, certificates */

	/** True when an object changed, was asked to reconcile, or its interval passed. */
	#due(kind: string, object: KubeObject, every: number, delay = 2 * SECOND): boolean {
		const now = this.#store.now();
		const key = `${kind}/${object.metadata.uid}`;
		const asked = object.metadata.annotations?.['reconcile.fluxcd.io/requestedAt'];
		const fresh =
			object.status?.observedGeneration === (object.metadata.generation ?? 1) &&
			(!asked || asked === object.status?.lastHandledReconcileAt);
		const at = this.#pending.get(key);

		if (!fresh) {
			// Something was asked for: say so, then answer a moment later. A
			// controller that answers in the same instant looks like a mock.
			if (at === undefined || at > now + delay) {
				this.#pending.set(key, now + (this.seeding ? 0 : delay));
				if (!this.seeding && readyOf(object)) {
					this.#verdict(
						kind,
						object,
						'Unknown',
						'Progressing',
						'Reconciliation in progress',
						false
					);
				}
				return this.seeding;
			}
		} else if (at === undefined) {
			this.#pending.set(key, now + every);
			return false;
		}
		if (now < this.#pending.get(key)!) return false;
		this.#pending.set(key, now + every);
		return true;
	}

	#verdict(
		kind: string,
		object: KubeObject,
		status: 'True' | 'False' | 'Unknown',
		reason: string,
		message: string,
		handled = true
	): void {
		this.#store.update(kind, object, (draft) => {
			draft.status = {
				...draft.status,
				conditions: conditions(
					draft.status?.conditions,
					[{ type: 'Ready', status, reason, message }],
					this.seeding ? born(object) : this.#store.now()
				),
				...(handled
					? {
							observedGeneration: draft.metadata.generation ?? 1,
							lastHandledReconcileAt:
								draft.metadata.annotations?.['reconcile.fluxcd.io/requestedAt']
						}
					: {})
			};
		});
	}

	#externalSecrets(): void {
		const kind = 'external-secrets.io/externalsecrets';
		for (const object of this.#store.list(kind)) {
			if (!this.#due(kind, object, 30 * SECOND)) continue;
			const entries = (object.spec.data ?? []) as Array<{
				secretKey: string;
				remoteRef: { key: string; property: string };
			}>;
			const wrong = entries.findIndex(
				(e) => !this.#facts.vault[e.remoteRef.key]?.includes(e.remoteRef.property)
			);
			if (wrong >= 0) {
				const { key, property } = entries[wrong].remoteRef;
				const cause = this.#facts.vault[key]
					? `property ${property} does not exist in key ${key}`
					: 'Secret does not exist';
				const message = `error processing spec.data[${wrong}] (key: ${key}), err: ${cause}`;
				this.#verdict(kind, object, 'False', 'SecretSyncedError', message);
				this.#event(object, 'Warning', 'UpdateFailed', message, 'external-secrets');
				continue;
			}
			this.#verdict(kind, object, 'True', 'SecretSynced', 'secret synced');
			this.#secret(
				object,
				object.spec.target.name,
				'Opaque',
				entries.map((e) => e.secretKey)
			);
		}
	}

	#secret(owner: KubeObject, name: string, type: string, keys: string[]): void {
		const existing = this.#store.get('/secrets', owner.metadata.namespace, name);
		if (existing && keys.every((k) => k in (existing.data ?? {}))) return;
		this.#store.put('/secrets', {
			apiVersion: 'v1',
			kind: 'Secret',
			type,
			metadata: {
				name,
				namespace: owner.metadata.namespace,
				...(this.seeding ? { creationTimestamp: owner.metadata.creationTimestamp } : {}),
				ownerReferences: [
					{
						kind: owner.kind!,
						name: owner.metadata.name,
						uid: owner.metadata.uid!,
						controller: true
					}
				]
			},
			data: Object.fromEntries(keys.map((k) => [k, btoa(`invented-for-the-demo-${k}`)]))
		});
	}

	#certificates(): void {
		const kind = 'cert-manager.io/certificates';
		for (const object of this.#store.list(kind)) {
			if (!this.#due(kind, object, 30 * SECOND, 4 * SECOND)) continue;
			const lost = (object.spec.dnsNames as string[]).find((h) => !this.#facts.dns.includes(h));
			if (lost) {
				this.#verdict(
					kind,
					object,
					'False',
					'DoesNotExist',
					'Issuing certificate as Secret does not exist'
				);
				this.#event(
					object,
					'Warning',
					'Failed',
					`Waiting for HTTP-01 challenge propagation: failed to perform self check GET request 'http://${lost}/.well-known/acme-challenge/': dial tcp: lookup ${lost} on 10.96.0.10:53: no such host`,
					'cert-manager-challenges'
				);
				continue;
			}
			this.#verdict(kind, object, 'True', 'Ready', 'Certificate is up to date and has not expired');
			this.#secret(object, object.spec.secretName, 'kubernetes.io/tls', ['tls.crt', 'tls.key']);
		}
	}

	/* ------------------------------------------------------------- nodes */

	/** What a node's kubelet sees in use, system daemons included. */
	nodeUsage(node: KubeObject): { cpu: number; memory: number } {
		const total = { cpu: 0.18, memory: 740 * MI };
		for (const pod of this.#store.list('/pods')) {
			if (pod.spec?.nodeName !== node.metadata.name) continue;
			for (const container of pod.spec.containers) {
				const used = this.usage(pod, container);
				total.cpu += used.cpu;
				total.memory += used.memory;
			}
		}
		return total;
	}

	#nodes(): void {
		for (const node of this.#store.list('/nodes')) {
			const allocatable = quantity(node.status.allocatable.memory);
			const tight = this.nodeUsage(node).memory / allocatable > PRESSURE;
			this.#store.update('/nodes', node, (draft) => {
				draft.status.conditions = conditions(
					draft.status.conditions,
					[
						tight
							? {
									type: 'MemoryPressure',
									status: 'True',
									reason: 'KubeletHasInsufficientMemory',
									message: 'kubelet has insufficient memory available'
								}
							: {
									type: 'MemoryPressure',
									status: 'False',
									reason: 'KubeletHasSufficientMemory',
									message: 'kubelet has sufficient memory available'
								},
						{
							type: 'DiskPressure',
							status: 'False',
							reason: 'KubeletHasNoDiskPressure',
							message: 'kubelet has no disk pressure'
						},
						{
							type: 'PIDPressure',
							status: 'False',
							reason: 'KubeletHasSufficientPID',
							message: 'kubelet has sufficient PID available'
						},
						{
							type: 'Ready',
							status: 'True',
							reason: 'KubeletReady',
							message: 'kubelet is posting ready status'
						}
					],
					this.#store.now()
				);
			});
			if (tight) {
				this.#event(
					node,
					'Warning',
					'EvictionThresholdMet',
					'Attempting to reclaim memory',
					'kubelet'
				);
			}
		}
	}

	/* -------------------------------------------------------------- flux */

	#sources(): void {
		for (const resource of ['gitrepositories', 'helmrepositories']) {
			const kind = `source.toolkit.fluxcd.io/${resource}`;
			for (const object of this.#store.list(kind)) {
				if (object.spec?.suspend || !this.#due(kind, object, 5 * MINUTE)) continue;
				this.#verdict(
					kind,
					object,
					'True',
					'Succeeded',
					`stored artifact for revision '${REVISION}'`
				);
			}
		}
	}

	#helmReleases(): void {
		const kind = 'helm.toolkit.fluxcd.io/helmreleases';
		for (const release of this.#store.list(kind)) {
			if (release.spec?.suspend || !this.#due(kind, release, 5 * MINUTE, 3 * SECOND)) continue;
			const { chart, version } = release.spec.chart.spec;
			const fact = this.#facts.charts[chart];
			const target = `${release.metadata.namespace}/${release.metadata.name}`;
			const wrong = fact?.integers.find(
				(key) => key in (release.spec.values ?? {}) && !Number.isInteger(release.spec.values[key])
			);
			if (wrong) {
				const message = `Helm upgrade failed for release ${target} with chart ${chart}@${version}: values don't meet the specifications of the schema(s) in the following chart(s):\n${chart}:\n- at '/${wrong}': got ${typeof release.spec.values[wrong]}, want integer\n`;
				this.#verdict(kind, release, 'False', 'UpgradeFailed', message);
				this.#event(release, 'Warning', 'UpgradeFailed', message, 'helm-controller');
				continue;
			}
			this.#verdict(
				kind,
				release,
				'True',
				'UpgradeSucceeded',
				`Helm upgrade succeeded for release ${target}.v8 with chart ${chart}@${version}`
			);
			const deployment =
				fact?.deployment &&
				this.#store.get('apps/deployments', release.metadata.namespace, fact.deployment);
			const replicas = release.spec.values?.replicaCount;
			if (deployment && replicas !== undefined) {
				this.#store.update('apps/deployments', deployment, (draft) => {
					draft.spec.replicas = replicas;
				});
			}
		}
	}

	#kustomizations(): void {
		const kind = 'kustomize.toolkit.fluxcd.io/kustomizations';
		for (const object of this.#store.list(kind)) {
			if (object.spec?.suspend || !this.#due(kind, object, MINUTE)) continue;

			const waitsFor = ((object.spec.dependsOn ?? []) as Array<{ name: string }>).find((d) => {
				const other = this.#store.get(kind, object.metadata.namespace, d.name);
				return !other || readyOf(other)?.status !== 'True';
			});
			if (waitsFor) {
				const message = `dependency '${object.metadata.namespace}/${waitsFor.name}' is not ready`;
				this.#verdict(kind, object, 'False', 'DependencyNotReady', message);
				continue;
			}

			// Without `wait`, Flux applies and does not look back.
			const unhealthy = (object.spec.wait ? this.#store.list('apps/deployments') : [])
				.filter(
					(d) => d.metadata.labels?.['kustomize.toolkit.fluxcd.io/name'] === object.metadata.name
				)
				.filter((d) => (d.status?.readyReplicas ?? 0) < (d.spec.replicas ?? 1));
			if (unhealthy.length) {
				const list = unhealthy
					.map((d) => `Deployment/${d.metadata.namespace}/${d.metadata.name} status: 'InProgress'`)
					.join(', ');
				const message = `health check failed after 2m0s: timeout waiting for: [${list}]`;
				this.#verdict(kind, object, 'False', 'HealthCheckFailed', message);
				this.#event(object, 'Warning', 'HealthCheckFailed', message, 'kustomize-controller');
				continue;
			}
			this.#verdict(
				kind,
				object,
				'True',
				'ReconciliationSucceeded',
				`Applied revision: ${REVISION}`
			);
		}
	}

	/* ------------------------------------------------- events, garbage */

	#event(
		object: KubeObject,
		type: string,
		reason: string,
		message: string,
		component: string
	): void {
		const { name, uid } = object.metadata;
		const namespace = object.metadata.namespace ?? 'default';
		const id = `${name}.${hash(`${uid}/${reason}/${message}`).toString(16)}`;
		const now = this.#store.now();
		const known = this.#store.get('/events', namespace, id);
		if (known && now - Date.parse(known.lastTimestamp) < 45 * SECOND) return;

		// What was already broken on arrival has been saying so for a while.
		const since = Math.max(born(object), now - 55 * MINUTE);
		const count = known
			? known.count + 1
			: this.seeding
				? 1 + Math.round((now - since) / (4 * MINUTE))
				: 1;
		this.#store.put('/events', {
			apiVersion: 'v1',
			kind: 'Event',
			metadata: { name: id, namespace, creationTimestamp: stamp(this.seeding ? since : now) },
			involvedObject: {
				kind: object.kind,
				apiVersion: object.apiVersion,
				namespace: object.metadata.namespace,
				name,
				uid
			},
			type,
			reason,
			message,
			source: { component },
			firstTimestamp: known?.firstTimestamp ?? stamp(this.seeding ? since : now),
			lastTimestamp: stamp(this.seeding ? now - (hash(id) % 150) * SECOND : now),
			count
		});
	}

	/** Removes what nothing owns any more, and events nobody will read again. */
	#collect(): void {
		const owners = new Set(
			[
				'apps/deployments',
				'apps/replicasets',
				'apps/statefulsets',
				'apps/daemonsets',
				'batch/jobs',
				'batch/cronjobs'
			]
				.flatMap((kind) => this.#store.list(kind))
				.map((o) => o.metadata.uid)
		);
		for (const kind of ['apps/replicasets', 'batch/jobs', '/pods']) {
			for (const object of this.#store.list(kind)) {
				const owner = object.metadata.ownerReferences?.[0]?.uid;
				if (owner && !owners.has(owner) && !leaving(object)) this.delete(kind, object);
			}
		}
		const old = this.#store.now() - 60 * MINUTE;
		for (const event of this.#store.list('/events')) {
			if (Date.parse(event.lastTimestamp) < old) this.#store.remove('/events', event);
		}
	}
}

/** What the invented Git repository is at. */
export const REVISION = 'main@sha1:4be1a7d09c52e6f3b8d1740a95ce2f6b03d8e417';

/** Minute and hour of a cron expression; the demo has nothing monthly. */
function dueAt(schedule: string, minute: number): boolean {
	const [m, h] = schedule.split(' ');
	const at = new Date(minute * MINUTE);
	const fits = (field: string, value: number) =>
		field === '*' ||
		(field.startsWith('*/') ? value % Number(field.slice(2)) === 0 : Number(field) === value);
	return fits(m, at.getUTCMinutes()) && fits(h, at.getUTCHours());
}
