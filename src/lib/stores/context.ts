import { getContext, setContext } from 'svelte';
import type { AppState } from './app.svelte';

const KEY = Symbol('guaita-app');

export function setAppState(state: AppState): void {
	setContext(KEY, state);
}

export function getAppState(): AppState {
	const state = getContext<AppState | undefined>(KEY);
	if (!state) throw new Error('No AppState in context: call setAppState() in +layout.svelte');
	return state;
}
