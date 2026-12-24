/// <reference types="@sveltejs/kit" />
/// <reference lib="webworker" />

import { build, files, version } from '$service-worker';

/**
 * Minimal service worker: it makes the application installable and lets it
 * start offline, nothing more.
 *
 * No cluster data is ever cached. That is deliberate: a dashboard showing an
 * hour-old state without saying so is more dangerous than one that refuses to
 * open. `/api/*` is therefore always served from the network, and a failure
 * stays a visible failure.
 */

const worker = self as unknown as ServiceWorkerGlobalScope;
const CACHE = `guaita-shell-${version}`;

/**
 * The whole Nerd Fonts, 1.2 MB each: only a terminal needs one, and a terminal
 * needs the network. Installing the application must not download them.
 */
const isWholeFont = (path: string) => path.endsWith('.woff2') && !path.endsWith('-text.woff2');

/** Versioned assets: their content never changes for a given URL. */
const SHELL = [...build, ...files].filter((path) => !isWholeFont(path));
/** What gets cached at install time, entry page included. */
const PRECACHE = [...SHELL, '/'];

worker.addEventListener('install', (event) => {
	event.waitUntil(
		caches
			.open(CACHE)
			.then((cache) => cache.addAll(PRECACHE))
			.then(() => worker.skipWaiting())
	);
});

worker.addEventListener('activate', (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
			.then(() => worker.clients.claim())
	);
});

worker.addEventListener('fetch', (event) => {
	const request = event.request;
	if (request.method !== 'GET') return;

	const url = new URL(request.url);
	if (url.origin !== location.origin) return;
	// Anything touching the cluster or the session goes over the network.
	if (url.pathname.startsWith('/api/')) return;

	// The shell is immutable (versioned paths): the cache is authoritative.
	if (SHELL.includes(url.pathname)) {
		event.respondWith(caches.match(request).then((hit) => hit ?? fetch(request)));
		return;
	}

	// Navigation: network first, falling back to the entry page so the
	// application still starts with no connection — it will then show its own
	// errors, which is the useful information.
	if (request.mode === 'navigate') {
		event.respondWith(
			fetch(request).catch(async () => (await caches.match('/')) ?? Response.error())
		);
	}
});
