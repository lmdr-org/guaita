import type { KubeObject } from '$lib/kube/types';
import { stamp, uid } from './random';

/**
 * What etcd is to the real thing: the objects, one growing version number, and
 * enough history for a watch to resume from the version it last saw.
 *
 * Stored objects are never mutated. A write replaces them, so a watch event can
 * carry the object as it was and a reader can hold on to one safely.
 */

export type Change = {
	version: number;
	type: 'ADDED' | 'MODIFIED' | 'DELETED';
	/** `group/resource`, as in `kindKey`. */
	kind: string;
	object: KubeObject;
};

/** Past this, a watch resuming from an old version gets the real 410. */
const HISTORY = 4000;

const idOf = (namespace: string | undefined, name: string) => `${namespace ?? ''}/${name}`;

export class Store {
	#objects = new Map<string, Map<string, KubeObject>>();
	#history: Change[] = [];
	#version = 48_210;
	#listeners = new Set<() => void>();
	#clock: () => number;

	constructor(clock: () => number) {
		this.#clock = clock;
	}

	get version(): number {
		return this.#version;
	}

	now = (): number => this.#clock();

	list(kind: string, namespace?: string): KubeObject[] {
		const all = [...(this.#objects.get(kind)?.values() ?? [])];
		return namespace ? all.filter((o) => o.metadata.namespace === namespace) : all;
	}

	get(kind: string, namespace: string | undefined, name: string): KubeObject | undefined {
		return this.#objects.get(kind)?.get(idOf(namespace, name));
	}

	/** Creates or replaces. The version, uid and creation time are the store's. */
	put(kind: string, object: KubeObject): KubeObject {
		const { namespace, name } = object.metadata;
		const previous = this.get(kind, namespace, name);
		const version = ++this.#version;
		const stored: KubeObject = {
			...object,
			metadata: {
				...object.metadata,
				uid:
					previous?.metadata.uid ??
					object.metadata.uid ??
					uid(`${kind}/${namespace ?? ''}/${name}/${version}`),
				resourceVersion: String(version),
				creationTimestamp:
					previous?.metadata.creationTimestamp ??
					object.metadata.creationTimestamp ??
					stamp(this.now())
			}
		};
		let collection = this.#objects.get(kind);
		if (!collection) this.#objects.set(kind, (collection = new Map()));
		collection.set(idOf(namespace, name), stored);
		this.#record({ version, type: previous ? 'MODIFIED' : 'ADDED', kind, object: stored });
		return stored;
	}

	/**
	 * Rewrites an object only when something in it really changed. The
	 * controllers run every second: writing regardless would send every watcher
	 * the whole cluster every second.
	 */
	update(kind: string, object: KubeObject, change: (draft: KubeObject) => void): KubeObject {
		const current = this.get(kind, object.metadata.namespace, object.metadata.name) ?? object;
		const draft = structuredClone(current);
		change(draft);
		return JSON.stringify(draft) === JSON.stringify(current) ? current : this.put(kind, draft);
	}

	remove(kind: string, object: KubeObject): void {
		const id = idOf(object.metadata.namespace, object.metadata.name);
		const stored = this.#objects.get(kind)?.get(id);
		if (!stored) return;
		this.#objects.get(kind)!.delete(id);
		const version = ++this.#version;
		this.#record({
			version,
			type: 'DELETED',
			kind,
			object: { ...stored, metadata: { ...stored.metadata, resourceVersion: String(version) } }
		});
	}

	/** Changes after a version, or `undefined` when that version is too old to know. */
	since(version: number): Change[] | undefined {
		const oldest = this.#history[0]?.version;
		if (oldest !== undefined && version < oldest - 1) return undefined;
		return this.#history.filter((c) => c.version > version);
	}

	onChange(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	#record(change: Change): void {
		this.#history.push(change);
		if (this.#history.length > HISTORY) this.#history.splice(0, this.#history.length - HISTORY);
		for (const listener of this.#listeners) listener();
	}
}
