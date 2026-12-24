/**
 * What the home screen costs a phone.
 *
 * Opens the app in Chromium at 390 px, lets it sweep for a while, and adds up
 * the bytes that crossed the wire, as DevTools counts them (encoded, headers
 * included). Read-only: it loads the page and presses nothing.
 *
 *   node scripts/measure-home.mjs http://localhost:5240 [seconds]
 *
 * CHROMIUM=/path/to/chrome when playwright has no browser of its own.
 */
import { chromium } from 'playwright-core';

const base = process.argv[2] ?? 'http://localhost:5173';
const seconds = Number(process.argv[3] ?? 75);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const context = await browser.newContext({
	viewport: { width: 390, height: 844 },
	deviceScaleFactor: 2,
	isMobile: true,
	hasTouch: true,
	// The worker precaches the shell in the background: measured on its own.
	serviceWorkers: 'block'
});
const page = await context.newPage();
const cdp = await context.newCDPSession(page);
await cdp.send('Network.enable');

const started = Date.now();
const seen = new Map();
cdp.on('Network.requestWillBeSent', ({ requestId, request }) => {
	seen.set(requestId, { url: request.url, at: Date.now() - started, bytes: 0, raw: 0 });
});
cdp.on('Network.dataReceived', ({ requestId, dataLength }) => {
	const entry = seen.get(requestId);
	if (entry) entry.raw += dataLength;
});
cdp.on('Network.loadingFinished', ({ requestId, encodedDataLength }) => {
	const entry = seen.get(requestId);
	if (entry) entry.bytes = encodedDataLength;
});

await page.goto(base);
await page.waitForFunction(
	() =>
		/\d+ failing|All clear|Nothing failing|no verdict/.test(
			document.querySelector('h1')?.getAttribute('aria-label') ?? ''
		),
	undefined,
	{ timeout: 60_000 }
);
const verdictAt = Date.now() - started;
await page.waitForTimeout(3_000);
const settledAt = Date.now() - started;
await page.waitForTimeout(Math.max(0, seconds * 1000 - settledAt));

const kib = (n) => `${(n / 1024).toFixed(0)} KiB`;
const all = [...seen.values()].filter((r) => r.url.startsWith(base));
const sum = (list, key) => list.reduce((n, r) => n + r[key], 0);
const api = all.filter((r) => new URL(r.url).pathname.startsWith('/api/'));
const first = api.filter((r) => r.at <= settledAt);
const later = api.filter((r) => r.at > settledAt);
const pods = (list) =>
	list.filter((r) => /\/api\/k8s\/api\/v1\/pods(\?|$)/.test(r.url.replace(base, ''))).length;
const discovery = first.filter((r) =>
	/\/api\/k8s\/(api(\/v1)?|apis(\/[^/]+\/[^/]+)?)$/.test(new URL(r.url).pathname)
);
const fonts = all.filter((r) => r.url.includes('/fonts/'));
const shell = all.filter((r) => !api.includes(r) && !fonts.includes(r));

console.log(
	JSON.stringify(
		{
			verdict: `${(verdictAt / 1000).toFixed(1)} s`,
			observed: `${seconds} s`,
			startup: {
				requests: first.length,
				discovery: discovery.length,
				podLists: pods(first),
				wire: kib(sum(first, 'bytes')),
				json: kib(sum(first, 'raw'))
			},
			afterwards: {
				requests: later.length,
				podLists: pods(later),
				wire: kib(sum(later, 'bytes')),
				json: kib(sum(later, 'raw'))
			},
			fonts: kib(sum(fonts, 'bytes')),
			shell: kib(sum(shell, 'bytes'))
		},
		null,
		2
	)
);

await browser.close();
