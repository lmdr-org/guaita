import { listQuery } from './path';
import { kubeErrorFrom, type KubeObject, type ListOptions, type WatchEvent } from './types';

/**
 * A watch that ends on its own, read in one piece.
 *
 * The apiserver first sends everything since the version asked for, then keeps
 * the connection until the timeout. One second is the shortest it takes.
 */
export const changesQuery = (opts: ListOptions): string =>
	listQuery(
		{ ...opts, limit: undefined, continue: undefined },
		{ watch: 'true', allowWatchBookmarks: 'true', timeoutSeconds: '1' }
	);

/**
 * Parses the answer: one JSON event per line.
 *
 * Throws on anything it cannot read. A line cut short means the connection was,
 * and skipping it would lose the change it carried.
 */
export function parseChanges(body: string): WatchEvent[] {
	return body
		.split('\n')
		.filter(Boolean)
		.map((line) => {
			const raw = JSON.parse(line) as { type: string; object: KubeObject };
			if (raw.type === 'BOOKMARK') {
				return { type: 'BOOKMARK', resourceVersion: raw.object.metadata.resourceVersion ?? '' };
			}
			if (raw.type === 'ERROR') {
				const status = raw.object as unknown as { code?: number };
				throw kubeErrorFrom(status.code ?? 500, raw.object);
			}
			return { type: raw.type as 'ADDED' | 'MODIFIED' | 'DELETED', object: raw.object };
		});
}
