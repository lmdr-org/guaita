/**
 * Plays the demo in a real browser, the way a stranger would.
 *
 *   node scripts/try-demo.mjs http://localhost:4173 [folder for screenshots]
 *
 * It repairs one fault from the YAML editor, scales another away, looks at the
 * other clusters, and fails if a page throws, if anything is asked of a server
 * beyond the site itself, or if a screen scrolls sideways on a phone.
 *
 * CHROMIUM=/path/to/chrome when playwright has no browser of its own.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const base = (process.argv[2] ?? 'http://localhost:4173').replace(/\/$/, '');
const shots = process.argv[3];
if (shots) mkdirSync(shots, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const problems = [];

const SCREENS = [
	{ name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
	{ name: 'desktop', viewport: { width: 1360, height: 860 } }
];

async function visit(screen, mode) {
	const { name, ...options } = screen;
	const label = `${name}-${mode}`;
	const context = await browser.newContext({ ...options, deviceScaleFactor: 2 });
	await context.addInitScript((m) => localStorage.setItem('mode-watcher-mode', m), mode);
	const page = await context.newPage();
	page.setDefaultTimeout(10_000);
	const note = (what) => problems.push(`${label}: ${what}`);
	page.on('pageerror', (e) => note(`threw ${e.message}`));
	page.on('console', (m) => m.type() === 'error' && note(`console: ${m.text()}`));
	page.on('request', (r) => {
		const url = new URL(r.url());
		const mine = url.href.startsWith(base) || ['data:', 'blob:'].includes(url.protocol);
		if (!mine) note(`asked ${url.origin}${url.pathname}`);
		if (/\/api\//.test(url.pathname)) note(`asked the server for ${url.pathname}`);
	});
	const shot = async (what) => {
		const wide = await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth
		);
		if (wide > 0) note(`${what} is ${wide}px wider than the screen`);
		if (shots) await page.screenshot({ path: join(shots, `${label}-${what}.png`) });
	};
	const verdict = (pattern) =>
		page.waitForFunction(
			(p) => new RegExp(p).test(document.querySelector('h1')?.getAttribute('aria-label') ?? ''),
			pattern,
			{ timeout: 20_000 }
		);

	await page.goto(`${base}/?demo`);
	await verdict('\\d+ failing');
	await page.waitForTimeout(400);
	await shot('home');
	await page.getByRole('link', { name: /repaired/ }).click();
	await page.waitForTimeout(200);
	await shot('to-find');
	return { page, shot, verdict, note, context };
}

/** The whole story, once: on the phone, at night. */
async function play() {
	const { page, shot, verdict, context } = await visit(SCREENS[0], 'dark');

	await page
		.getByRole('link', { name: /^ledger-/ })
		.first()
		.click();
	await page
		.getByText(/killed for using too much memory/i)
		.first()
		.waitFor();
	await shot('ledger');
	await page.getByRole('tab', { name: 'Logs' }).click();
	await page.waitForTimeout(600);
	await shot('ledger-logs');

	await page.goto(`${base}/r/apps/v1/deployments/payments/ledger`);
	await page.getByRole('tab', { name: 'YAML' }).click();
	await page.getByRole('button', { name: /edit/i }).first().click();
	const editor = page.locator('.cm-content');
	await editor.waitFor();
	await shot('ledger-yaml');
	// By hand, as a person would. The editor only draws the lines on screen, so
	// scroll first; the request comes before the limit, which is the second.
	const limit = editor.locator('.cm-line', { hasText: 'memory: 256Mi' }).nth(1);
	for (let i = 0; i < 20 && !(await limit.count()); i++) {
		await page.locator('.cm-scroller').evaluate((el) => el.scrollBy(0, 200));
		await page.waitForTimeout(80);
	}
	await limit.click();
	await page.keyboard.press('End');
	for (let i = 0; i < '256Mi'.length; i++) await page.keyboard.press('Backspace');
	await page.keyboard.type('512Mi');
	await page
		.getByRole('button', { name: /save|apply/i })
		.first()
		.click();
	await page.waitForTimeout(500);
	await shot('ledger-saved');
	await page.getByRole('link', { name: '1/9 repaired' }).waitFor({ timeout: 25_000 });
	console.log('ledger repaired from the YAML editor');
	await page.getByRole('link', { name: '1/9 repaired' }).click();
	await verdict('failing');
	await shot('after');
	await context.close();
}

/** The clusters that show the other verdicts, chosen before the page loads. */
async function other(contextName, expected, what) {
	const { page, shot, verdict, note, context } = await visit(SCREENS[0], 'dark');
	await page.keyboard.press(':');
	await page.getByPlaceholder(/kube-system/).fill(contextName);
	await page.waitForTimeout(300);
	await shot(`palette-${what}`);
	await page.keyboard.press('Enter');
	await verdict(expected);
	await page.waitForTimeout(500);
	await shot(what);
	if (what === 'unreachable' && (await page.getByText('CrashLoopBackOff').count())) {
		note('shows the failures of the cluster it left');
	}
	console.log(`${contextName}: ${await page.locator('h1').first().getAttribute('aria-label')}`);
	await context.close();
}

/** The reflex of anybody who knows k9s, at the speed they type it. */
async function prompt() {
	const { page, shot, context } = await visit(SCREENS[1], 'dark');
	await page.keyboard.type(':po', { delay: 60 });
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/r\/core\/v1\/pods$/);
	await page.waitForTimeout(500);
	await shot('pods');
	await context.close();
}

const steps = [
	play,
	async () => (await visit(SCREENS[0], 'light')).context.close(),
	prompt,
	async () => (await visit(SCREENS[1], 'light')).context.close(),
	() => other('lighthouse', 'All clear', 'all-clear'),
	() => other('harbour-visitor', 'failing|Nothing', 'visitor'),
	() => other('breakwater', 'no verdict|Reading', 'unreachable')
];
const only = process.argv[4]?.split(',').map(Number);
for (const [i, step] of steps.entries()) {
	if (only && !only.includes(i)) continue;
	await step().catch((e) => problems.push(`step ${i}: ${e.message.split('\n')[0]}`));
}
await browser.close();

for (const problem of [...new Set(problems)]) console.error(`✖ ${problem}`);
console.log(problems.length ? 'the demo has problems' : 'the demo plays, start to end');
process.exit(problems.length ? 1 : 0);
