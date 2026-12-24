<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import HeartPulseIcon from '@lucide/svelte/icons/heart-pulse';
	import BoxesIcon from '@lucide/svelte/icons/boxes';
	import SettingsIcon from '@lucide/svelte/icons/settings';
	import SquareTerminalIcon from '@lucide/svelte/icons/square-terminal';
	import WaypointsIcon from '@lucide/svelte/icons/waypoints';
	import { getAppState } from '$lib/stores/context';

	type Props = { onsearch: () => void; class?: string };
	let { onsearch, class: className }: Props = $props();

	const app = getAppState();

	// Four destinations around one prompt. The toolbox takes the last slot where
	// it exists — it is what one reaches for when something is wrong — and
	// Settings moves up to the status line, which always carries it.
	const left = [
		{ href: resolve('/'), label: 'health', icon: HeartPulseIcon },
		{ href: resolve('/resources'), label: 'kinds', icon: BoxesIcon }
	];
	const right = $derived([
		{ href: resolve('/graph'), label: 'graph', icon: WaypointsIcon },
		app.toolbox
			? { href: resolve('/toolbox'), label: 'shell', icon: SquareTerminalIcon }
			: { href: resolve('/settings'), label: 'settings', icon: SettingsIcon }
	]);

	const isActive = (href: string) =>
		href === resolve('/') ? page.url.pathname === href : page.url.pathname.startsWith(href);
</script>

{#snippet item({ href, label, icon: Icon }: (typeof left)[number])}
	{@const active = isActive(href)}
	<a
		{href}
		aria-current={active ? 'page' : undefined}
		class={[
			'relative flex flex-1 flex-col items-center justify-center gap-1 text-[0.6875rem] transition-colors',
			active ? 'text-primary' : 'text-muted-foreground active:text-foreground'
		]}
	>
		<!-- The cursor bar: the active slot is lit along the rule, the way a TUI
		     marks the focused pane. -->
		<span
			aria-hidden="true"
			class={['absolute inset-x-3 -top-px h-0.5', active ? 'bg-primary' : 'bg-transparent']}
		></span>
		<Icon class="size-5" strokeWidth={1.75} />
		{label}
	</a>
{/snippet}

<!--
	Navigation at the bottom: the top of the screen is out of thumb reach on a
	modern phone. The centre is not a destination but the prompt — `:` in k9s —
	from which every kind, namespace, context and command is one word away.
-->
<nav
	aria-label="Main"
	class={[
		'fixed inset-x-0 bottom-0 z-30 border-t border-rule bg-background safe-bottom',
		className
	]}
>
	<div class="mx-auto flex h-14 max-w-2xl items-stretch">
		{#each left as entry (entry.href)}
			{@render item(entry)}
		{/each}

		<div class="flex flex-1 items-center justify-center">
			<button
				type="button"
				onclick={onsearch}
				aria-label="Go to: kinds, namespaces, contexts, commands"
				class="flex h-11 w-14 items-center justify-center rounded-[2px] border border-b-[3px] border-primary bg-primary text-[1.625rem] leading-none font-bold text-primary-foreground transition-transform active:translate-y-px active:border-b"
			>
				:
			</button>
		</div>

		{#each right as entry (entry.href)}
			{@render item(entry)}
		{/each}
	</div>
</nav>
