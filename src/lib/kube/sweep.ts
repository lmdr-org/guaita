import { isRefusal } from './coverage';
import { gvrKey } from './path';
import type { KubeTransport } from './transport';
import { KubeError, type GVR, type KubeObject, type ListResult } from './types';

/**
 * Collections read again and again, for the price of what changed.
 *
 * The home screen looks at every pod and deployment each thirty seconds. On a
 * phone that was four megabytes a minute to learn, most of the time, nothing.
 * The first read lists; the next ones ask for the changes since, and the whole
 * collection is listed again when that cannot be answered in full.
 *
 * Whatever happens, `read` returns the collection as it is now or throws. It
 * never returns the one it had: an old list with a fresh timestamp is the one
 * thing a dashboard must not show.
 */

/** A full read from time to time, in case something was missed all the same. */
const RELIST_MS = 10 * 60_000;

/** Below this a list is one small answer, sooner than a one-second watch. */
const WORTH_FOLLOWING = 20;

type Held = { items: Map<string, KubeObject>; version: string; listedAt: number };

export type Collection = {
	items: KubeObject[];
	/** Objects past the limit, which were not read. */
	left: number;
};

const idOf = ({ metadata }: KubeObject) => `${metadata.namespace ?? ''}/${metadata.name}`;

export class Sweep {
	#transport: KubeTransport;
	#held = new Map<string, Held>();
	/** Kinds this identity may list and not watch: asked once, then listed. */
	#unwatchable = new Set<string>();

	constructor(transport: KubeTransport) {
		this.#transport = transport;
	}

	/** Forgets everything: another cluster, or somebody who wants to be sure. */
	reset(): void {
		this.#held.clear();
		this.#unwatchable.clear();
	}

	async read(
		gvr: GVR,
		opts: { namespace?: string; limit?: number },
		signal?: AbortSignal
	): Promise<Collection> {
		const key = `${gvrKey(gvr)}@${opts.namespace ?? ''}`;
		const held = this.#held.get(key);
		if (
			held &&
			held.items.size >= WORTH_FOLLOWING &&
			Date.now() - held.listedAt < RELIST_MS &&
			!this.#unwatchable.has(key)
		) {
			try {
				return await this.#follow(gvr, opts.namespace, held, signal);
			} catch (e) {
				this.#held.delete(key);
				if (signal?.aborted) throw e;
				if (isRefusal(e instanceof KubeError ? e.code : undefined)) this.#unwatchable.add(key);
			}
		}
		return this.#list(key, gvr, opts, signal);
	}

	async #list(
		key: string,
		gvr: GVR,
		opts: { namespace?: string; limit?: number },
		signal?: AbortSignal
	): Promise<Collection> {
		const { items, metadata } = (await this.#transport.list(
			gvr,
			{ ...opts, format: 'object' },
			signal
		)) as ListResult;
		// Cut at the limit: following it would leave the rest out for good.
		if (metadata?.continue) {
			this.#held.delete(key);
			return { items, left: metadata.remainingItemCount ?? 1 };
		}
		if (metadata?.resourceVersion) {
			this.#held.set(key, {
				items: new Map(items.map((o) => [idOf(o), o])),
				version: metadata.resourceVersion,
				listedAt: Date.now()
			});
		}
		return { items, left: 0 };
	}

	async #follow(
		gvr: GVR,
		namespace: string | undefined,
		held: Held,
		signal?: AbortSignal
	): Promise<Collection> {
		const events = await this.#transport.changes(
			gvr,
			{ namespace, format: 'object', resourceVersion: held.version },
			signal
		);
		for (const event of events) {
			if (event.type === 'ERROR') throw new KubeError(event.code, event.reason, event.reason);
			if (event.type === 'BOOKMARK') {
				held.version = event.resourceVersion || held.version;
				continue;
			}
			if (event.type === 'DELETED') held.items.delete(idOf(event.object));
			else held.items.set(idOf(event.object), event.object);
			held.version = event.object.metadata.resourceVersion ?? held.version;
		}
		return { items: [...held.items.values()], left: 0 };
	}
}
