<script lang="ts">
	import './layout.css';
	import { untrack } from 'svelte';
	import { asset, resolve } from '$app/paths';
	import { ModeWatcher } from 'mode-watcher';
	import { Toaster } from '$lib/components/ui/sonner';
	import BottomNav from '$lib/components/BottomNav.svelte';
	import SideNav from '$lib/components/SideNav.svelte';
	import CommandPalette from '$lib/components/CommandPalette.svelte';
	import NamespacePicker from '$lib/components/NamespacePicker.svelte';
	import ClusterPicker from '$lib/components/ClusterPicker.svelte';
	import ContextPicker from '$lib/components/ContextPicker.svelte';
	import { DEMO_ONLY } from '$lib/demo/mode';
	import { setAppState } from '$lib/stores/context';
	import { isNative, setTransport } from '$lib/transport';
	import { page } from '$app/state';
	import { matches, isTyping } from '$lib/shortcut';
	import ThemeToggle from '$lib/components/ThemeToggle.svelte';
	import Logo from '$lib/components/tui/Logo.svelte';
	import { freshness } from '$lib/stores/freshness.svelte';
	import SettingsIcon from '@lucide/svelte/icons/settings';
	import { paintNativeChrome, theme, THEME_COLORS } from '$lib/theme.svelte';
	import { toolboxWindow } from '$lib/toolboxWindow.svelte';

	let { data, children } = $props();

	// Injected once, at the root: this is what lets everything under
	// `src/lib/components/` stay unaware of whether it runs in a browser or in
	// a Tauri webview. `untrack` states explicitly that we capture the initial
	// value: the root `load` never replays, and the AppState is unique for the
	// whole lifetime of the application.
	const app = untrack(() => data.app);

	/**
	 * `?bare` strips the application's own chrome. The popup already has none of
	 * the browser's, and a terminal sharing its window with a navigation it
	 * cannot use is just a smaller terminal.
	 */
	const bare = $derived(page.url.searchParams.has('bare') || page.url.pathname === '/shell');

	// Desktop only: there is no second window on a phone, and no Ctrl key to
	// press. The handler is skipped inside the popup itself, where the shortcut
	// would close the very window it is typed in.
	$effect(() => {
		if (bare || !app.toolbox) return;

		const onKeydown = (event: KeyboardEvent) => {
			if (isTyping(event.target) || !matches(app.toolboxShortcut, event)) return;
			event.preventDefault();
			toolboxWindow.toggle();
		};

		window.addEventListener('keydown', onKeydown);
		return () => window.removeEventListener('keydown', onKeydown);
	});
	setTransport(app.transport);
	setAppState(app);

	let paletteOpen = $state(false);

	/**
	 * The pickers appear as there is something to choose.
	 *
	 * A deployment running on its own ServiceAccount has one apiserver and no
	 * contexts at all; a kubeconfig with a single context has nothing to switch
	 * within. The cluster picker is the exception — it stays visible even alone,
	 * because "which cluster am I about to restart this in" is worth answering
	 * without a tap.
	 */
	const showCluster = $derived(app.contexts.length > 0);
	const showContext = $derived(
		app.contexts.filter((context) => context.cluster === app.cluster).length > 1
	);

	// The webview repaints itself from the `.dark` class; the frame around it
	// cannot. Re-run on every change rather than only on the toggle: `system`
	// keeps moving on its own, and the phone switching to night mode at sunset
	// has to reach the status bar too.
	$effect(() => {
		void paintNativeChrome(theme.dark);
	});

	$effect(() => {
		// A failure is kept in `discoveryError`, which the views read.
		app.load().catch(() => {});
	});

	$effect(() => {
		// The demo site has nothing worth starting offline.
		if (isNative() || DEMO_ONLY || !('serviceWorker' in navigator)) return;
		void navigator.serviceWorker.register(asset('/service-worker.js'), { type: 'module' });
	});

	// `Ctrl/Cmd+K` as every desktop tool has it, and `:` as k9s has it — the
	// thumb-reachable prompt key in the dock does the same on a phone.
	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'k' && (event.metaKey || event.ctrlKey)) {
			event.preventDefault();
			paletteOpen = !paletteOpen;
		} else if (event.key === ':' && !paletteOpen && !isTyping(event.target)) {
			event.preventDefault();
			paletteOpen = true;
		}
	}

	/**
	 * The mark's pupil is the connection light: a blinking cursor while the
	 * cluster answers, a steady red block when discovery failed.
	 */
	const live = $derived(!!app.discovery && !app.discoveryError);

	/**
	 * The phase printed in the status line. The view on screen reports its own;
	 * without one, only a failed discovery is worth saying — "live" on a page
	 * that streams nothing would be a claim nobody measured.
	 */
	const phase = $derived(freshness.phase ?? (app.discoveryError ? 'lost' : undefined));
</script>

<svelte:window onkeydown={onKeydown} />

<!--
	One shell, two shapes. Below `md` it is a phone app: a bottom bar in thumb
	reach and a single narrow column. From `md` up it is a desktop app: a
	persistent sidebar carrying the pinned resources, no bottom bar, and a wider
	column. The breakpoint is expressed in CSS wherever it can be; `media` is only
	consulted where a *different component* is needed.
-->
<!--
	`h-dvh` and not `min-h-dvh`: a virtualised list sizes itself with `flex-1`,
	and `flex-1` only resolves to something bounded if an ancestor has a
	*definite* height. Under `min-h-dvh` the chain grows to fit its content, the
	list viewport reports the height of all its rows, and every row renders —
	exactly what the virtualisation exists to avoid. Each page owns its scrolling.
-->
<div class="flex h-dvh flex-col overflow-hidden">
	{#if !bare}
		<!-- The status line: where you are, before anything else. Which cluster
		     you are about to restart something in is worth answering without a
		     tap, so the scope is always printed here, on every screen. -->
		<header class="sticky top-0 z-30 border-b border-rule bg-background safe-top safe-x">
			<div class="flex h-11 w-full items-center gap-1 px-2 md:h-12 md:px-3">
				<a
					href={resolve('/')}
					aria-label="Guaita, cluster health"
					class="flex shrink-0 items-center gap-2 pr-1 text-sm font-bold"
				>
					<Logo {live} lost={!!app.discoveryError} class="h-4 w-6 text-primary" />
					<span class="hidden md:inline">Guaita</span>
				</a>

				<!-- `min-w-0` on the row and on every picker: without it a long
				     context name refuses to shrink and pushes the rest off-screen
				     instead of truncating. -->
				<nav aria-label="Scope" class="flex min-w-0 flex-1 items-center">
					{#if showCluster}
						<ClusterPicker />
					{/if}
					{#if showContext}
						<ContextPicker />
					{/if}
					<NamespacePicker />
				</nav>

				{#if phase}
					<span
						role="status"
						class={[
							'flex shrink-0 items-center gap-1.5 px-1.5 text-xs font-semibold',
							phase === 'live' && 'text-success',
							phase === 'stale' && 'text-warning',
							phase === 'lost' && 'text-destructive'
						]}
					>
						<span aria-hidden="true" class="size-2 bg-current"></span>
						{phase}
					</span>
				{/if}
				<ThemeToggle class="hidden shrink-0 md:inline-flex" />
				{#if app.toolbox}
					<a
						href={resolve('/settings')}
						aria-label="Settings"
						class={[
							'flex size-9 shrink-0 items-center justify-center md:hidden',
							page.url.pathname.startsWith('/settings') ? 'text-primary' : 'text-muted-foreground'
						]}
					>
						<SettingsIcon class="size-[1.125rem]" strokeWidth={1.75} />
					</a>
				{/if}
			</div>
		</header>
		{#if app.transport.kind === 'demo'}
			{#await import('$lib/demo/DemoStrip.svelte') then { default: DemoStrip }}
				<DemoStrip />
			{/await}
		{/if}
	{/if}

	<div class="mx-auto flex min-h-0 w-full flex-1">
		{#if !bare}
			<SideNav class="hidden overflow-y-auto md:flex" onsearch={() => (paletteOpen = true)} />
		{/if}

		<main class={['flex min-h-0 min-w-0 flex-1 flex-col', !bare && 'pb-nav md:pb-0']}>
			<div class="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col md:max-w-none">
				{@render children()}
			</div>
		</main>
	</div>

	{#if !bare}
		<BottomNav class="md:hidden" onsearch={() => (paletteOpen = true)} />
	{/if}
</div>

<!--
	`defaultMode="dark"`: the application shipped hardcoded dark, and a release
	that silently turns light on every phone set to light is not a new feature,
	it is a regression. Following the system stays one tap away.

	`themeColors` is what repaints the browser and PWA chrome — the Android
	status bar in a *browser* tab, and the task-switcher card. The Tauri build
	needs more than a meta tag and gets it from `paintNativeChrome`.
-->
<ModeWatcher defaultMode="dark" themeColors={THEME_COLORS} />

<CommandPalette bind:open={paletteOpen} />
<!--
	Pushed below the status bar. `top-center` puts a toast exactly where Android
	draws the clock and the notification icons: it overlapped them, and the part
	that overlapped could not be tapped. The safe-area inset is zero on a desktop
	browser, so the same value serves both.
-->
<Toaster
	position="top-center"
	closeButton
	offset={{ top: 'calc(env(safe-area-inset-top) + 0.75rem)' }}
	mobileOffset={{
		top: 'calc(env(safe-area-inset-top) + 0.75rem)',
		left: '0.75rem',
		right: '0.75rem'
	}}
/>
