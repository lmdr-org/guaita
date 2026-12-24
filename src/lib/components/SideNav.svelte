<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { gvrOf } from '$lib/kube/discovery';
	import { gvrKey } from '$lib/kube/path';
	import type { ApiResource } from '$lib/kube/types';
	import { resourceListHref } from '$lib/routes';
	import { getAppState } from '$lib/stores/context';
	import HeartPulseIcon from '@lucide/svelte/icons/heart-pulse';
	import BoxesIcon from '@lucide/svelte/icons/boxes';
	import WaypointsIcon from '@lucide/svelte/icons/waypoints';
	import SettingsIcon from '@lucide/svelte/icons/settings';
	import SquareTerminalIcon from '@lucide/svelte/icons/square-terminal';

	type Props = { onsearch: () => void; class?: string };
	let { onsearch, class: className }: Props = $props();

	const app = getAppState();

	const items = $derived([
		{ href: resolve('/'), label: 'health', icon: HeartPulseIcon },
		{ href: resolve('/resources'), label: 'kinds', icon: BoxesIcon },
		{ href: resolve('/graph'), label: 'graph', icon: WaypointsIcon },
		...(app.toolbox
			? [{ href: resolve('/toolbox'), label: 'toolbox', icon: SquareTerminalIcon }]
			: []),
		{ href: resolve('/settings'), label: 'settings', icon: SettingsIcon }
	]);

	const pinned = $derived(
		app.favourites.map((k) => app.discovery?.byKey[k]).filter((r): r is ApiResource => !!r)
	);

	const isActive = (href: string) =>
		href === resolve('/') ? page.url.pathname === href : page.url.pathname.startsWith(href);

	/** What k9s would accept at its prompt: the shortest alias, else the plural. */
	const alias = (r: ApiResource) =>
		r.shortNames?.length ? [...r.shortNames].sort((a, b) => a.length - b.length)[0] : r.resource;
</script>

<!--
	Desktop navigation. The phone gets a dock because the top of the screen is
	out of thumb reach; a mouse has no such problem, and a sidebar can hold the
	pinned kinds as well — each printed with the alias you would type at the
	prompt, so the sidebar teaches the palette.
-->
<nav
	aria-label="Main"
	class={['w-60 shrink-0 flex-col gap-5 border-r border-rule bg-sidebar px-3 py-4', className]}
>
	<button
		type="button"
		onclick={onsearch}
		class="group flex h-9 items-center gap-2 rounded-[2px] border border-rule px-2 text-left text-sm text-muted-foreground transition-colors hover:border-primary hover:text-foreground"
	>
		<span class="font-bold text-primary">:</span>
		<span class="flex-1">go to…</span>
		<kbd class="keycap">⌘K</kbd>
	</button>

	<div class="flex flex-col">
		{#each items as item (item.href)}
			{@const Icon = item.icon}
			{@const active = isActive(item.href)}
			<a
				href={item.href}
				aria-current={active ? 'page' : undefined}
				class={[
					'flex h-8 items-center gap-2.5 rounded-[2px] px-2 text-sm transition-colors',
					active
						? 'bg-primary font-semibold text-primary-foreground'
						: 'text-muted-foreground hover:bg-muted hover:text-foreground'
				]}
			>
				<Icon class="size-4" strokeWidth={1.75} />
				{item.label}
			</a>
		{/each}
	</div>

	{#if pinned.length}
		<section class="pane flex flex-col px-1 pt-3 pb-1 [--pane-ground:var(--sidebar)]">
			<h2 class="pane-title">pinned</h2>
			{#each pinned as resource (gvrKey(resource))}
				{@const href = resourceListHref(gvrOf(resource))}
				{@const active = page.url.pathname === href}
				<a
					{href}
					aria-current={active ? 'page' : undefined}
					class={[
						'flex h-7 items-baseline gap-2 rounded-[2px] px-1.5 pt-1 text-sm transition-colors',
						active
							? 'bg-primary text-primary-foreground'
							: 'text-foreground/85 hover:bg-muted hover:text-foreground'
					]}
				>
					<span class="min-w-0 flex-1 truncate">{resource.kind}</span>
					<span class={['text-xs', active ? 'opacity-70' : 'text-muted-foreground']}>
						:{alias(resource)}
					</span>
				</a>
			{/each}
		</section>
	{/if}
</nav>
