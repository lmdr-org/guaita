import type { KubeObject } from '$lib/kube/types';
import { isReady, Controllers, type Facts } from './controllers';
import type { World } from './build';
import { harbour, harbourFacts, harbourReleases } from './harbour';
import { lighthouse, lighthouseFacts } from './lighthouse';
import { KINDS, kindKey, type DemoKind } from './kinds';
import { stamp } from './random';
import { Store } from './store';

/**
 * One invented cluster, alive.
 *
 * Time is a parameter so that tests can live through ten minutes in one, and
 * so that the past can be played before anyone looks: the cluster is laid down
 * thirty seconds ago and brought forward, which leaves rollouts half done and
 * events dated the way they would be.
 */

const BEFORE = 30_000;
const STEP = 1000;

type Release = { namespace: string; name: string; image: string; secondsAgo: number };

export class DemoCluster {
	readonly store: Store;
	readonly controllers: Controllers;
	readonly kinds: DemoKind[];
	#now: number;
	#timer: ReturnType<typeof setInterval> | undefined;

	constructor(
		world: (now: number) => World,
		facts: Facts,
		options: { now?: number; without?: string[]; releases?: Release[] } = {}
	) {
		const arrival = options.now ?? Date.now();
		this.#now = arrival - BEFORE;
		this.kinds = KINDS.filter((k) => !options.without?.includes(k.group));
		this.store = new Store(() => this.#now);
		this.controllers = new Controllers(this.store, facts);

		for (const { kind, object } of world(arrival).seeds) this.store.put(kind, object);
		this.controllers.tick();
		this.controllers.tick();
		for (const release of options.releases ?? []) {
			if (release.secondsAgo * 1000 >= BEFORE) this.#release(release);
		}
		// Settled: from here on, time passes and new pods are new.
		for (let i = 0; i < 3; i++) this.controllers.tick();
		this.controllers.seeding = false;

		while (this.#now + STEP <= arrival) {
			this.#now += STEP;
			for (const release of options.releases ?? []) {
				if (Math.abs(this.#now - (arrival - release.secondsAgo * 1000)) < STEP / 2) {
					this.#release(release);
				}
			}
			this.controllers.tick();
		}
	}

	get now(): number {
		return this.#now;
	}

	#release({ namespace, name, image }: Release): void {
		const deployment = this.store.get('apps/deployments', namespace, name);
		if (!deployment) return;
		this.store.update('apps/deployments', deployment, (draft) => {
			draft.spec.template.spec.containers[0].image = image;
			draft.metadata.generation = (draft.metadata.generation ?? 1) + 1;
		});
	}

	/** Lets time pass, one second at a time. */
	advance(seconds: number): void {
		for (let i = 0; i < seconds; i++) {
			this.#now += STEP;
			this.controllers.tick();
		}
	}

	/** Follows the wall clock. */
	run(): void {
		this.#timer ??= setInterval(() => {
			const behind = Math.floor((Date.now() - this.#now) / STEP);
			// A tab left in the background for an hour does not owe an hour of
			// seconds: it jumps, and the controllers settle from there.
			if (behind > 60) this.#now = Date.now() - 30 * STEP;
			this.advance(Math.min(Math.max(behind, 0), 30));
		}, STEP);
	}

	stop(): void {
		clearInterval(this.#timer);
		this.#timer = undefined;
	}

	kind(group: string, resource: string): DemoKind | undefined {
		return this.kinds.find((k) => k.group === group && k.resource === resource);
	}

	/** Objects of a kind — computed, for the two that metrics-server serves. */
	list(kind: DemoKind, namespace?: string): KubeObject[] {
		if (kind.group !== 'metrics.k8s.io') return this.store.list(kindKey(kind), namespace);
		const taken = { timestamp: stamp(this.#now), window: '15s' };
		const amount = (used: { cpu: number; memory: number }) => ({
			cpu: `${Math.round(used.cpu * 1e9)}n`,
			memory: `${Math.round(used.memory / 1024)}Ki`
		});
		if (kind.resource === 'nodes') {
			return this.store.list('/nodes').map((node) => ({
				metadata: { name: node.metadata.name, creationTimestamp: taken.timestamp },
				...taken,
				usage: amount(this.controllers.nodeUsage(node))
			}));
		}
		return this.store
			.list('/pods', namespace)
			.filter(isReady)
			.map((pod) => ({
				metadata: {
					name: pod.metadata.name,
					namespace: pod.metadata.namespace,
					labels: pod.metadata.labels,
					creationTimestamp: taken.timestamp
				},
				...taken,
				containers: pod.spec.containers.map((c: { name: string; image: string }) => ({
					name: c.name,
					usage: amount(this.controllers.usage(pod, c))
				}))
			}));
	}
}

export const openHarbour = (now?: number): DemoCluster =>
	new DemoCluster(harbour, harbourFacts, { now, releases: harbourReleases });

export const openLighthouse = (now?: number): DemoCluster =>
	new DemoCluster(lighthouse, lighthouseFacts, {
		now,
		without: [
			'metrics.k8s.io',
			'kustomize.toolkit.fluxcd.io',
			'helm.toolkit.fluxcd.io',
			'source.toolkit.fluxcd.io',
			'cert-manager.io',
			'external-secrets.io'
		]
	});
