import { AppState } from '$lib/stores/app.svelte';
import { loadTransport } from '$lib/transport';

// No SSR: the transport is chosen at runtime (HTTP on the web, IPC under
// Tauri) and only exists in the browser or the webview. Rendering server-side
// would mean a third path to the apiserver, for nothing.
export const ssr = false;
export const prerender = false;

export async function load() {
	const transport = await loadTransport();
	return { app: new AppState(transport) };
}
