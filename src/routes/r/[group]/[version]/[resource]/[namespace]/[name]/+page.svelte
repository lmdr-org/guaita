<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { isTyping } from '$lib/shortcut';
	import HealthBadge from '$lib/components/HealthBadge.svelte';
	import { healthOf } from '$lib/kube/health';
	import { gvrKey } from '$lib/kube/path';
	import type { KubeObject } from '$lib/kube/types';
	import { gvrFromParams, namespaceFromParam, resourceListHref } from '$lib/routes';
	import { getAppState } from '$lib/stores/context';
	import { getTransport } from '$lib/transport';
	import ActionsMenu from '$lib/components/ActionsMenu.svelte';
	import Describe from '$lib/components/Describe.svelte';
	import LogViewer from '$lib/components/LogViewer.svelte';
	import ResourceChain from '$lib/components/ResourceChain.svelte';
	import Terminal from '$lib/components/Terminal.svelte';
	import YamlBlock from '$lib/components/YamlBlock.svelte';
	import YamlEditor from '$lib/components/YamlEditor.svelte';
	import * as Alert from '$lib/components/ui/alert';
	import * as Tabs from '$lib/components/ui/tabs';
	import { Button } from '$lib/components/ui/button';
	import { Skeleton } from '$lib/components/ui/skeleton';
	import ChevronLeftIcon from '@lucide/svelte/icons/chevron-left';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';

	const app = getAppState();
	const transport = getTransport();

	const gvr = $derived(gvrFromParams(page.params as Parameters<typeof gvrFromParams>[0]));
	const namespace = $derived(namespaceFromParam(page.params.namespace));
	const name = $derived(page.params.name!);
	const resource = $derived(app.discovery?.byKey[gvrKey(gvr)]);

	let object = $state<KubeObject | undefined>(undefined);
	let error = $state<string | undefined>(undefined);
	let loading = $state(false);
	let reloadToken = $state(0);
	let tab = $state('describe');
	let editing = $state(false);

	/**
	 * The raw escape hatch, offered only where it leads somewhere.
	 *
	 * Two sources, because they answer different questions: `verbs` says the
	 * *type* supports being replaced — a few aggregated APIs do not — and the
	 * rules review says *this user* may do it here. Hiding the button when the
	 * apiserver would refuse is better than a 403 after a page of typing.
	 */
	const canEdit = $derived(
		(resource?.verbs?.includes('update') ?? true) && app.permissions.allows('update', gvr)
	);

	// Leaving the object, or the cluster, ends the edit: a buffer still open
	// against something nobody is looking at any more is how a save lands on the
	// wrong thing.
	//
	// And it returns to Describe. This route renders every resource, so following
	// a link from the graph — or from one object's chain to another — reuses the
	// component and keeps whatever tab was open. Landing on the graph of the
	// thing you just opened *from* a graph is disorienting; Describe is what
	// "open this" means.
	//
	// A `?tab=` in the address wins: it is how the list's key bar lands straight
	// on a pod's logs or its shell, one tap from the row.
	$effect(() => {
		void [gvr, name, namespace, app.epoch];
		editing = false;
		tab = page.url.searchParams.get('tab') ?? 'describe';
	});

	// So does leaving the tab. Separate from the above so that opening the
	// editor from the actions menu — which sets the tab and the flag in the same
	// breath — is not undone by the effect that watches the object.
	$effect(() => {
		if (tab !== 'yaml') editing = false;
	});

	$effect(() => {
		// Explicit dependencies: changing the name without changing the route
		// must trigger a reload.
		const [g, n, ns] = [gvr, name, namespace];
		void reloadToken;
		// And on a cluster switch: the same name in another cluster is another
		// object, and re-fetching is how we find out it is not there at all.
		void app.epoch;

		let cancelled = false;
		loading = true;
		error = undefined;

		transport
			.get(g, n, ns)
			.then((result) => {
				// Items fetched individually do carry their kind, but a `get` on some
				// aggregated APIs does not — and every health and describe rule keys
				// off it.
				if (!cancelled) object = result.kind ? result : { ...result, kind: resource?.kind };
			})
			.catch((e: unknown) => {
				if (!cancelled) {
					object = undefined;
					error = e instanceof Error ? e.message : String(e);
				}
			})
			.finally(() => {
				if (!cancelled) loading = false;
			});

		return () => {
			cancelled = true;
		};
	});

	const isPod = $derived(object?.kind === 'Pod' || gvr.resource === 'pods');
	const health = $derived(object ? healthOf(object) : undefined);

	/**
	 * The shell is offered only where it can actually work: a running pod, on a
	 * deployment that enabled it, through the web transport. The native app
	 * talks to the apiserver directly and has no WebSocket relay of its own yet.
	 */
	const canShell = $derived(
		isPod &&
			object?.status?.phase === 'Running' &&
			// The native build owns its own exec session, so the server-side flag
			// does not apply to it — there is no server in that path to disable.
			(transport.kind === 'tauri' || app.session?.features?.terminal === true)
	);

	/**
	 * The views of one object, each on the key k9s gives it. The letters are
	 * printed on the tabs, so the phone shows the desktop its shortcuts.
	 */
	const tabs = $derived([
		{ value: 'describe', key: 'd', label: 'describe' },
		...(isPod ? [{ value: 'logs', key: 'l', label: 'logs' }] : []),
		...(canShell ? [{ value: 'shell', key: 's', label: 'shell' }] : []),
		{ value: 'graph', key: 'g', label: 'graph' },
		{ value: 'yaml', key: 'y', label: 'yaml' }
	]);

	// A deep link to a tab this object does not have — `?tab=shell` on a pod
	// that is not running — falls back to Describe rather than to a blank pane.
	$effect(() => {
		if (object && !tabs.some((t) => t.value === tab)) tab = 'describe';
	});

	function onKeydown(event: KeyboardEvent) {
		if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
		if (editing) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			void goto(resourceListHref(gvr));
			return;
		}
		const target = tabs.find((t) => t.key === event.key);
		if (target) {
			event.preventDefault();
			tab = target.value;
		}
	}
</script>

<svelte:head><title>{name} — Guaita</title></svelte:head>
<svelte:window onkeydown={onKeydown} />

<!--
	The header is fixed and the active tab owns the rest of the height. That is
	what lets the log pane fill the screen instead of being a short box inside a
	scrolling page — following logs on a phone is unusable in a 200px window.
-->
<div class="flex min-h-0 flex-1 flex-col">
	<div class="flex shrink-0 items-center gap-1 px-1 pt-2 pb-1 md:px-4 md:pt-4">
		<Button
			variant="ghost"
			size="icon"
			href={resourceListHref(gvr)}
			aria-label="Back to {resource?.kind ?? gvr.resource} (Esc)"
			class="size-10 shrink-0 text-muted-foreground"
		>
			<ChevronLeftIcon class="size-5" />
		</Button>
		<div class="min-w-0 flex-1">
			<!-- The name, then where it lives, the way k9s titles a view:
			     `Pod(monitoring)`. Coloured by state, like the row it came from. -->
			<h1
				class={[
					'truncate text-lg leading-tight font-bold md:text-xl',
					health?.tone === 'error' && 'text-destructive',
					health?.tone === 'warn' && 'text-warning',
					health?.tone === 'progressing' && 'text-progressing'
				]}
			>
				{name}
			</h1>
			<p class="truncate text-xs text-muted-foreground">
				<a href={resourceListHref(gvr)} class="font-semibold text-primary hover:underline"
					>{resource?.kind ?? gvr.resource}</a
				>({namespace ?? 'cluster'})
			</p>
		</div>
		{#if health}
			<HealthBadge {health} class="hidden max-w-40 shrink sm:inline-flex" />
		{/if}
		<Button
			variant="ghost"
			size="icon"
			aria-label="Reload"
			disabled={loading || editing}
			onclick={() => reloadToken++}
			class="size-10 shrink-0 text-muted-foreground"
		>
			<RefreshCwIcon class={loading ? 'animate-spin' : undefined} />
		</Button>
		{#if object}
			<ActionsMenu
				{object}
				{gvr}
				{resource}
				onchanged={() => reloadToken++}
				onedit={canEdit
					? () => {
							tab = 'yaml';
							editing = true;
						}
					: undefined}
			/>
		{/if}
	</div>

	{#if error}
		<div class="px-3">
			<Alert.Root variant="destructive">
				<TriangleAlertIcon />
				<Alert.Title>Cannot read</Alert.Title>
				<Alert.Description>{error}</Alert.Description>
			</Alert.Root>
		</div>
	{:else if !object}
		<div class="px-3"><Skeleton class="h-64 w-full" /></div>
	{:else}
		<Tabs.Root bind:value={tab} class="flex min-h-0 flex-1 flex-col gap-2">
			<!-- Scrolls sideways rather than squeezing: five labelled keys fit a
			     phone, and a sixth someday should not crush them. -->
			<Tabs.List
				class="h-auto! w-auto shrink-0 justify-start gap-1 overflow-x-auto border-b border-rule px-3 pb-2 md:px-6"
			>
				{#each tabs as t (t.value)}
					<Tabs.Trigger
						value={t.value}
						class="h-9 flex-none gap-1.5 px-2.5 text-sm md:h-8 md:px-3 [&[data-state=inactive]_.key]:text-primary"
					>
						<!-- The shortcut, where there is a keyboard to press it on. -->
						<span class="key hidden text-xs font-bold opacity-80 md:inline">{t.key}</span>
						{t.label}
					</Tabs.Trigger>
				{/each}
			</Tabs.List>

			<Tabs.Content value="describe" class="min-h-0 flex-1 overflow-y-auto px-3 pb-3 md:px-6">
				<Describe {object} />
			</Tabs.Content>

			{#if isPod}
				<Tabs.Content value="logs" class="flex min-h-0 flex-1 flex-col pb-3">
					<!-- Mounted only while the tab is active: rendering it eagerly would
					     open a log stream against the apiserver as soon as anyone looked
					     at a pod. -->
					{#if tab === 'logs'}
						<LogViewer pod={object} />
					{/if}
				</Tabs.Content>
			{/if}

			{#if canShell}
				<Tabs.Content value="shell" class="flex min-h-0 flex-1 flex-col pb-3">
					<!-- Mounted only while active: opening the tab is what opens the
					     exec session, and an idle terminal still holds one. -->
					{#if tab === 'shell' && object}
						<Terminal pod={object} />
					{/if}
				</Tabs.Content>
			{/if}

			<Tabs.Content value="graph" class="flex min-h-0 flex-1 flex-col px-3 pb-3 md:px-6">
				<!-- Mounted only while active: opening the tab is what lists the
				     namespace, and that is a dozen collections. -->
				{#if tab === 'graph' && object}
					<ResourceChain {object} />
				{/if}
			</Tabs.Content>

			<!-- `overflow-y-auto` only when reading: the editor scrolls its own
			     viewport, and a scrollable ancestor would give it two. -->
			<Tabs.Content
				value="yaml"
				class={['flex min-h-0 flex-1 flex-col px-3 pb-3 md:px-6', !editing && 'overflow-y-auto']}
			>
				{#if editing}
					<!-- Deliberately not keyed on the object: a re-read arriving while
					     someone is typing must not replace what they have written. The
					     editor captured its own starting point, and a buffer that has
					     gone stale is caught on save by the resourceVersion, not by
					     being thrown away here. -->
					<YamlEditor
						{object}
						{gvr}
						onsaved={() => {
							editing = false;
							reloadToken++;
						}}
						oncancel={() => (editing = false)}
					/>
				{:else}
					<YamlBlock {object} onedit={canEdit ? () => (editing = true) : undefined} />
				{/if}
			</Tabs.Content>
		</Tabs.Root>
	{/if}
</div>
