/**
 * Reads a preference this browser kept, under the application's present name or
 * the one it had until December 2026.
 *
 * The rename to Guaita moved every key from `kubeye.` to `guaita.`. A value
 * found under the old name is moved over the first time it is read, so that an
 * upgrade does not cost anyone their namespace, their pins or their cluster.
 *
 * This only helps on the same address: a browser keeps these per origin, and
 * nothing here can reach what was kept under another host name.
 */
export function kept(storage: Storage, key: string): string | null {
	const value = storage.getItem(key);
	if (value !== null) return value;

	const before = key.replace(/^guaita\./, 'kubeye.');
	const old = before === key ? null : storage.getItem(before);
	if (old === null) return null;
	try {
		storage.setItem(key, old);
		storage.removeItem(before);
	} catch {
		// Quota full: it stays where it was, and is found there again next time.
	}
	return old;
}
