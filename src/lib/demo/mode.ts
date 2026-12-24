/**
 * Whether this tab is looking at the invented cluster.
 *
 * Per tab and not per browser: the demo is a visit, and a real cluster open in
 * the next tab must not turn into an invented one. The preferences follow the
 * same rule — namespace, favourites — so a visit leaves nothing behind.
 */
const KEY = 'guaita.demo';

/** Set by `pnpm build:demo`: a site that is the demo and nothing else. */
export const DEMO_ONLY = import.meta.env?.VITE_DEMO === '1';

export function inDemo(): boolean {
	if (DEMO_ONLY) return true;
	if (typeof sessionStorage === 'undefined') return false;
	try {
		// `?demo` makes the visit something one can link to.
		if (new URLSearchParams(location.search).has('demo')) sessionStorage.setItem(KEY, '1');
		return sessionStorage.getItem(KEY) === '1';
	} catch {
		return false;
	}
}

/** Both reload the page: the transport is chosen once, when it loads. */
export function enterDemo(home: string): void {
	sessionStorage.setItem(KEY, '1');
	location.assign(home);
}

export function leaveDemo(home: string): void {
	try {
		for (const key of Object.keys(sessionStorage)) {
			if (key.startsWith('guaita.')) sessionStorage.removeItem(key);
		}
	} catch {
		// Nothing was kept, nothing to clear.
	}
	location.assign(home);
}
