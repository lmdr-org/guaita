import { findResource, gvrOf } from '$lib/kube/discovery';
import { quantity } from '$lib/kube/format';
import { podLimits, podRequests, type Resources } from '$lib/kube/resources';
import { Sweep } from '$lib/kube/sweep';
import type { KubeTransport } from '$lib/kube/transport';
import type { ListResult } from '$lib/kube/types';
import type { AppState } from './app.svelte';

/**
 * Live CPU and memory per pod, joined with what each pod asked for.
 *
 * Two sources, because neither is enough alone: `metrics.k8s.io` knows the
 * usage but nothing about requests, and the Table API the list view watches
 * returns rendered cells with no `spec` at all. They are joined on
 * `namespace/name`.
 *
 * Polled rather than watched: metrics-server recomputes on its own cadence —
 * roughly every fifteen seconds — and there is no watch endpoint to subscribe
 * to. Asking more often than it publishes only costs requests. The pods
 * themselves are read once, then followed: what they ask for hardly ever
 * changes, and whole pods are the heaviest list a cluster has.
 */

export type PodUsage = {
	usage: Resources;
	requests: Resources;
	limits: Resources;
};

const REFRESH_MS = 20_000;

export const podKey = (namespace: string | undefined, name: string) => `${namespace ?? ''}/${name}`;

export class PodMetrics {
	rows = $state(new Map<string, PodUsage>());
	/** False when metrics-server is absent: the columns then say so once. */
	available = $state(false);

	#app: AppState;
	#transport: KubeTransport;
	#timer: ReturnType<typeof setInterval> | undefined;
	#inflight: AbortController | undefined;
	#sweep: Sweep;

	constructor(app: AppState) {
		this.#app = app;
		this.#transport = app.transport;
		this.#sweep = new Sweep(app.transport);
	}

	start(namespace: string | undefined): void {
		this.stop();
		this.#sweep.reset();
		void this.#load(namespace);
		this.#timer = setInterval(() => void this.#load(namespace), REFRESH_MS);
	}

	stop(): void {
		clearInterval(this.#timer);
		this.#timer = undefined;
		this.#inflight?.abort();
		this.#inflight = undefined;
	}

	async #load(namespace: string | undefined): Promise<void> {
		const index = this.#app.discovery;
		const metricsResource = index && findResource(index, 'metrics.k8s.io', 'pods');
		const podsResource = index && findResource(index, '', 'pods');
		if (!podsResource) return;
		if (!metricsResource) {
			this.available = false;
			return;
		}

		this.#inflight?.abort();
		const controller = new AbortController();
		this.#inflight = controller;

		try {
			const [metrics, pods] = await Promise.all([
				this.#transport.list(
					gvrOf(metricsResource),
					{ format: 'object', namespace },
					controller.signal
				) as Promise<ListResult>,
				this.#sweep.read(gvrOf(podsResource), { namespace, limit: 1000 }, controller.signal)
			]);
			if (controller.signal.aborted) return;

			const budgets = new Map<string, { requests: Resources; limits: Resources }>();
			for (const pod of pods.items) {
				budgets.set(podKey(pod.metadata.namespace, pod.metadata.name), {
					requests: podRequests(pod),
					limits: podLimits(pod)
				});
			}

			const next = new Map<string, PodUsage>();
			for (const item of metrics.items) {
				const containers = (item.containers ?? []) as Array<{
					usage?: { cpu?: string; memory?: string };
				}>;
				const usage = containers.reduce(
					(acc, c) => ({
						cpu: acc.cpu + quantity(c.usage?.cpu),
						memory: acc.memory + quantity(c.usage?.memory)
					}),
					{ cpu: 0, memory: 0 }
				);

				const key = podKey(item.metadata.namespace, item.metadata.name);
				const budget = budgets.get(key) ?? {
					requests: { cpu: 0, memory: 0 },
					limits: { cpu: 0, memory: 0 }
				};
				next.set(key, { usage, ...budget });
			}

			this.rows = next;
			this.available = true;
		} catch {
			// metrics-server present in discovery but not answering, or RBAC says
			// no: same outcome as not having it — the columns stay empty rather
			// than the view failing.
			if (!controller.signal.aborted) this.available = false;
		} finally {
			if (this.#inflight === controller) this.#inflight = undefined;
		}
	}
}
