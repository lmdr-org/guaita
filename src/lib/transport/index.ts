import { getContext, setContext } from 'svelte';
import { inDemo } from '$lib/demo/mode';
import type { KubeTransport } from '$lib/kube/transport';

const KEY = Symbol('kube-transport');

/** True inside the Tauri webview, false in a browser. */
export function isNative(): boolean {
	return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Picks the transport at runtime.
 *
 * Each is imported dynamically. `@tauri-apps/api` would otherwise end up in the
 * web bundle, where it is useless and where its platform detection throws on
 * load — and nobody looking at a real cluster should download an invented one.
 */
export async function loadTransport(): Promise<KubeTransport> {
	if (inDemo()) return (await import('$lib/demo/transport')).createDemoTransport();
	if (isNative()) return (await import('./tauri')).tauriTransport;
	return (await import('./http')).httpTransport;
}

export function setTransport(transport: KubeTransport): void {
	setContext(KEY, transport);
}

/**
 * Retrieves the transport injected at the root. The whole UI layer goes
 * through this, which makes every component testable with a fake transport.
 */
export function getTransport(): KubeTransport {
	const transport = getContext<KubeTransport | undefined>(KEY);
	if (!transport) {
		throw new Error('No KubeTransport in context: call setTransport() at the root');
	}
	return transport;
}
