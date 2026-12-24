import type { KubeObject } from '$lib/kube/types';
import type { DemoCluster } from './cluster';

/**
 * Everything the demo says, as text: the raw material for checking that none
 * of it comes from a real cluster.
 *
 * Used by `invented.test.ts`, which holds it to reserved names and addresses,
 * and by `scripts/check-demo-names.mjs`, which compares it to a live cluster.
 */

export function stringsIn(value: unknown, into = new Set<string>()): Set<string> {
	if (typeof value === 'string') into.add(value);
	else if (Array.isArray(value)) for (const item of value) stringsIn(item, into);
	else if (value && typeof value === 'object') {
		for (const [key, item] of Object.entries(value)) {
			into.add(key);
			stringsIn(item, into);
		}
	}
	return into;
}

/** Every object of every kind, metrics included. */
export const everything = (cluster: DemoCluster): KubeObject[] =>
	cluster.kinds.flatMap((kind) => cluster.list(kind));

/** Names a person chose: what would give a real cluster away. */
export function chosenNames(cluster: DemoCluster): Set<string> {
	const names = new Set<string>();
	for (const object of everything(cluster)) {
		// metrics-server repeats the names of pods and nodes, without a kind.
		if (!object.kind) continue;
		const { name, namespace, labels, ownerReferences } = object.metadata;
		if (namespace) names.add(namespace);
		// Generated names carry a hash: their owner is the one that was named.
		if (!ownerReferences?.length && !['Event', 'PersistentVolume'].includes(object.kind)) {
			names.add(name);
		}
		for (const key of ['app.kubernetes.io/name', 'kustomize.toolkit.fluxcd.io/name']) {
			if (labels?.[key]) names.add(labels[key]);
		}
	}
	return names;
}

/** Host names found in a text. A dot and a letter-only ending is enough. */
export const hostsIn = (text: string): string[] =>
	text.match(/(?<![\w./-])(?:[a-z0-9_-]+\.)+[a-z]{2,}(?![\w-])/gi) ?? [];

export const addressesIn = (text: string): string[] =>
	text.match(/(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?![\w.])/g) ?? [];
