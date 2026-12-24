import { healthOf, toneFromCells, type Health } from '$lib/kube/health';
import type { KubeTransport } from '$lib/kube/transport';
import {
	Expired,
	isTable,
	SessionExpired,
	type GVR,
	type KubeObject,
	type ListOptions,
	type ListResult,
	type TableColumn
} from '$lib/kube/types';

export type WatchStatus =
	| 'idle'
	| 'loading'
	/** Stream open, data current. */
	| 'live'
	/** Stream cut, retrying. What is on screen is ageing. */
	| 'reconnecting'
	/** Deliberately paused: the app is in the background. */
	| 'stale'
	| 'error';

export type Row = {
	/** `namespace/name`, stable for the whole lifetime of the object. */
	key: string;
	name: string;
	namespace?: string;
	cells: Array<string | number | boolean | null>;
	/** Partial metadata in table mode, full object in object mode. */
	object: KubeObject;
	health: Health;
};

export type WatchConfig = ListOptions & {
	gvr: GVR;
	/**
	 * Kind of the listed objects. Items inside a List carry no `kind` of their
	 * own, so object mode has to stamp it back before any health rule can match.
	 */
	kind?: string;
};

const keyOf = (obj: KubeObject) =>
	obj.metadata.namespace ? `${obj.metadata.namespace}/${obj.metadata.name}` : obj.metadata.name;

/**
 * A Kubernetes collection, kept current.
 *
 * Three things set it apart from a plain `fetch`:
 *
 *  - it resumes the watch where it left off (resourceVersion + bookmarks)
 *    instead of relisting on every network hiccup;
 *  - it pauses when the application goes to the background, because the mobile
 *    OS kills the sockets anyway, and it says so;
 *  - it exposes a freshness state. Letting people believe frozen data is fresh
 *    is the costliest defect this kind of tool has: you decide "the pod is
 *    running" while it has been crashing for ten minutes.
 */
export class ResourceWatch {
	columns = $state<TableColumn[]>([]);
	rows = $state<Row[]>([]);
	status = $state<WatchStatus>('idle');
	error = $state<string | undefined>(undefined);
	/** Timestamp of the last event received, for the freshness indicator. */
	lastEventAt = $state(0);

	#transport: KubeTransport;
	#config: WatchConfig | undefined;
	#index = new Map<string, Row>();
	#resourceVersion: string | undefined;
	#controller: AbortController | undefined;
	#generation = 0;
	#flushHandle: ReturnType<typeof setTimeout> | undefined;
	#attempt = 0;

	constructor(transport: KubeTransport) {
		this.#transport = transport;
	}

	/** (Re)starts on a new configuration. Idempotent. */
	start(config: WatchConfig): void {
		this.stop();
		this.#config = config;
		this.#index.clear();
		this.rows = [];
		this.columns = [];
		this.#resourceVersion = undefined;
		this.#attempt = 0;
		this.error = undefined;
		void this.#run(++this.#generation);
	}

	stop(): void {
		this.#generation++;
		this.#controller?.abort();
		this.#controller = undefined;
		if (this.#flushHandle) clearTimeout(this.#flushHandle);
		this.#flushHandle = undefined;
		this.status = 'idle';
	}

	/** Resumes after coming back to the foreground, or after a shown error. */
	resume(): void {
		if (!this.#config || this.status === 'live' || this.status === 'loading') return;
		this.#attempt = 0;
		void this.#run(++this.#generation);
	}

	/** Pauses without losing state: the app is going to the background. */
	suspend(): void {
		this.#generation++;
		this.#controller?.abort();
		this.#controller = undefined;
		if (this.status !== 'idle') this.status = 'stale';
	}

	/* --------------------------------------------------------------------- */

	async #run(generation: number): Promise<void> {
		const config = this.#config;
		if (!config) return;

		while (generation === this.#generation) {
			const controller = new AbortController();
			this.#controller = controller;

			try {
				if (!this.#resourceVersion) {
					this.status = 'loading';
					await this.#relist(config);
					if (generation !== this.#generation) return;
				}

				this.status = 'live';
				this.error = undefined;
				this.#attempt = 0;

				for await (const event of this.#transport.watch(
					config.gvr,
					{ ...config, resourceVersion: this.#resourceVersion },
					controller.signal
				)) {
					if (generation !== this.#generation) return;

					if (event.type === 'BOOKMARK') {
						// The only point of a bookmark: move the cursor forward
						// with no traffic, so that a resume does not relist.
						this.#resourceVersion = event.resourceVersion || this.#resourceVersion;
						continue;
					}
					if (event.type === 'ERROR') {
						if (event.code === 410) {
							this.#resourceVersion = undefined;
							break;
						}
						throw new Error(event.reason);
					}
					this.#applyEvent(event.type, event.object);
				}

				// Normal exit: the apiserver closes watches periodically. We go
				// straight back in, with the same resourceVersion.
				if (generation !== this.#generation) return;
			} catch (e) {
				if (controller.signal.aborted || generation !== this.#generation) return;

				if (e instanceof Expired) {
					this.#resourceVersion = undefined;
					continue;
				}
				if (e instanceof SessionExpired) {
					this.status = 'error';
					this.error = 'Session expired — reload the page to sign in again.';
					return;
				}

				this.status = 'reconnecting';
				this.error = e instanceof Error ? e.message : String(e);
				await this.#backoff(controller.signal);
			}
		}
	}

	async #relist(config: WatchConfig): Promise<void> {
		const result = await this.#transport.list(config.gvr, config);
		this.#index.clear();

		if (isTable(result)) {
			this.columns = result.columnDefinitions;
			const names = result.columnDefinitions.map((c) => c.name);
			for (const row of result.rows) {
				if (!row.object?.metadata) continue;
				const key = keyOf(row.object);
				this.#index.set(key, {
					key,
					name: row.object.metadata.name,
					namespace: row.object.metadata.namespace,
					cells: row.cells,
					object: row.object,
					health: toneFromCells(names, row.cells)
				});
			}
		} else {
			const list = result as ListResult;
			this.columns = [];
			for (const item of list.items) {
				const object = item.kind || !config.kind ? item : { ...item, kind: config.kind };
				const key = keyOf(object);
				this.#index.set(key, {
					key,
					name: object.metadata.name,
					namespace: object.metadata.namespace,
					cells: [],
					object,
					health: healthOf(object)
				});
			}
		}

		this.#resourceVersion = result.metadata?.resourceVersion;
		this.#scheduleFlush(true);
	}

	/**
	 * In table mode every watch event carries a single-row Table: the apiserver
	 * replays the same rendering as for the initial list, so the columns stay
	 * consistent for free.
	 */
	#applyEvent(type: 'ADDED' | 'MODIFIED' | 'DELETED', payload: KubeObject): void {
		if (isTable(payload)) {
			if (payload.columnDefinitions?.length) this.columns = payload.columnDefinitions;
			const names = this.columns.map((c) => c.name);
			for (const row of payload.rows ?? []) {
				if (!row.object?.metadata) continue;
				this.#upsert(type, {
					key: keyOf(row.object),
					name: row.object.metadata.name,
					namespace: row.object.metadata.namespace,
					cells: row.cells,
					object: row.object,
					health: toneFromCells(names, row.cells)
				});
				this.#resourceVersion = row.object.metadata.resourceVersion ?? this.#resourceVersion;
			}
			return;
		}

		this.#upsert(type, {
			key: keyOf(payload),
			name: payload.metadata.name,
			namespace: payload.metadata.namespace,
			cells: [],
			object: payload,
			health: healthOf(payload)
		});
		this.#resourceVersion = payload.metadata.resourceVersion ?? this.#resourceVersion;
	}

	#upsert(type: 'ADDED' | 'MODIFIED' | 'DELETED', row: Row): void {
		if (type === 'DELETED') this.#index.delete(row.key);
		else this.#index.set(row.key, row);
		this.lastEventAt = Date.now();
		this.#scheduleFlush(false);
	}

	/**
	 * Events arrive in bursts (a rollout is fifty events in two seconds).
	 * Copying and re-sorting three thousand rows on every event heats the phone
	 * up for nothing: we batch.
	 */
	#scheduleFlush(immediate: boolean): void {
		if (immediate) {
			if (this.#flushHandle) clearTimeout(this.#flushHandle);
			this.#flushHandle = undefined;
			this.#flush();
			return;
		}
		if (this.#flushHandle) return;
		this.#flushHandle = setTimeout(() => {
			this.#flushHandle = undefined;
			this.#flush();
		}, 120);
	}

	#flush(): void {
		this.rows = [...this.#index.values()].sort(
			(a, b) => (a.namespace ?? '').localeCompare(b.namespace ?? '') || a.name.localeCompare(b.name)
		);
	}

	async #backoff(signal: AbortSignal): Promise<void> {
		// 1s, 2s, 4s… capped at 30s. The cap matters as much as the ramp: a
		// cluster coming back up takes minutes, and we do not want to hammer it
		// throughout.
		const delay = Math.min(30_000, 1000 * 2 ** this.#attempt++);
		await new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, delay);
			signal.addEventListener(
				'abort',
				() => {
					clearTimeout(timer);
					resolve();
				},
				{ once: true }
			);
		});
	}
}

/**
 * Pauses and resumes a watch in step with page visibility.
 *
 * Call this from an `$effect`. On mobile the OS cuts sockets as soon as the
 * application goes to the background: without this, the user comes back to a
 * screen showing the state of twenty minutes ago, with nothing saying so.
 */
export function followVisibility(watch: ResourceWatch): () => void {
	if (typeof document === 'undefined') return () => {};

	const onChange = () => (document.hidden ? watch.suspend() : watch.resume());
	document.addEventListener('visibilitychange', onChange);
	// Waking from sleep does not always fire visibilitychange on iOS.
	window.addEventListener('focus', onChange);

	return () => {
		document.removeEventListener('visibilitychange', onChange);
		window.removeEventListener('focus', onChange);
	};
}
