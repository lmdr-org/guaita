<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { toast } from 'svelte-sonner';
	import * as Command from '$lib/components/ui/command';
	import * as Drawer from '$lib/components/ui/drawer';
	import { gvrOf, matchScore } from '$lib/kube/discovery';
	import { gvrKey } from '$lib/kube/path';
	import type { ApiResource, KubeObject, ListResult } from '$lib/kube/types';
	import { media } from '$lib/media.svelte';
	import { resourceDetailHref, resourceListHref } from '$lib/routes';
	import { ALL_NAMESPACES } from '$lib/stores/app.svelte';
	import { getAppState } from '$lib/stores/context';
	import { getTransport } from '$lib/transport';
	import { Spinner } from '$lib/components/ui/spinner';
	import { theme, THEME_MODES, type ThemeMode } from '$lib/theme.svelte';
	import BoxIcon from '@lucide/svelte/icons/box';
	import CloudIcon from '@lucide/svelte/icons/cloud';
	import LayersIcon from '@lucide/svelte/icons/layers';
	import MonitorIcon from '@lucide/svelte/icons/monitor';
	import MoonIcon from '@lucide/svelte/icons/moon';
	import StarIcon from '@lucide/svelte/icons/star';
	import SunIcon from '@lucide/svelte/icons/sun';
	import WaypointsIcon from '@lucide/svelte/icons/waypoints';

	type Props = { open: boolean };
	let { open = $bindable() }: Props = $props();

	const app = getAppState();
	const transport = getTransport();
	let query = $state('');

	/**
	 * The query is read as `<kind> <what>`, the way one types at a k9s prompt.
	 *
	 * The second word is deliberately ambiguous: `pods monitoring` should offer
	 * both "the monitoring namespace" and "pods whose name contains monitoring",
	 * because from a phone you rarely know which one you meant until you see it.
	 * Namespaces rank first — switching scope is cheap and reversible, opening
	 * the wrong object is a detour.
	 */
	const tokens = $derived(query.trim().split(/\s+/).filter(Boolean));
	const head = $derived(tokens[0] ?? '');
	const rest = $derived(tokens.slice(1).join(' '));

	const allResources = $derived(app.discovery?.all ?? []);

	const favourites = $derived(
		app.favourites.map((key) => app.discovery?.byKey[key]).filter((r): r is ApiResource => !!r)
	);

	function rank(list: ApiResource[], q: string): ApiResource[] {
		return list
			.map((r) => ({ r, score: matchScore(r, q) }))
			.filter(({ score }) => score > 0)
			.sort((a, b) => b.score - a.score)
			.map(({ r }) => r);
	}

	/** Kind the second word applies to. Only meaningful once there is one. */
	const targetKind = $derived(rest ? rank(allResources, head)[0] : undefined);

	// A cluster easily exposes 250 resources once CRDs are counted. We show only
	// a handful: beyond that, the list stops helping anyone choose.
	const kindResults = $derived(rest ? [] : rank(allResources, head).slice(0, 25));

	const namespaceResults = $derived.by(() => {
		const q = (rest || head).toLowerCase();
		if (!q) return [];
		return app.namespaces
			.filter((n) => n.toLowerCase().includes(q))
			.sort((a, b) => Number(b.toLowerCase().startsWith(q)) - Number(a.toLowerCase().startsWith(q)))
			.slice(0, 6);
	});

	/**
	 * Settings reachable by typing, not only by navigating.
	 *
	 * Kept separate from the resource search above because they match on a
	 * different thing: a resource is found by kind, a command by what it does.
	 * `keywords` exists so "night" and "theme" both find dark mode — the palette
	 * is used from a phone, where scrolling Settings to change one toggle is the
	 * detour this avoids.
	 */
	type PaletteCommand = {
		id: string;
		label: string;
		hint?: string;
		icon: typeof SunIcon;
		keywords: string;
		run: () => void;
	};

	const THEME_COMMANDS: Record<
		ThemeMode,
		{ label: string; icon: typeof SunIcon; keywords: string }
	> = {
		light: { label: 'Light theme', icon: SunIcon, keywords: 'theme appearance day bright' },
		dark: { label: 'Dark theme', icon: MoonIcon, keywords: 'theme appearance night' },
		system: {
			label: 'Theme: follow the system',
			icon: MonitorIcon,
			keywords: 'theme appearance auto os device'
		}
	};

	/**
	 * One entry per context, labelled by cluster.
	 *
	 * Contexts and not clusters: a cluster is reached *through* a context, and
	 * offering "cluster home" when two contexts lead there would leave the
	 * palette guessing which identity was meant. The cluster name is in the
	 * keywords, so typing it still finds them.
	 */
	const contextCommands = $derived<PaletteCommand[]>(
		app.contexts.map((context) => ({
			id: `ctx:${context.name}`,
			label: context.name,
			hint: context.name === app.context ? 'current' : context.cluster,
			icon: CloudIcon,
			keywords: `context cluster switch ${context.cluster} ${context.user ?? ''} ${context.server ?? ''}`,
			run: () => {
				void app.setContext(context.name).catch((e: unknown) => {
					toast.error('Cannot switch context', {
						description: e instanceof Error ? e.message : String(e)
					});
				});
			}
		}))
	);

	const commands = $derived<PaletteCommand[]>([
		// The graph has no slot in the bottom bar — five targets is already the
		// most a thumb hits reliably, and that file says so. On a phone this is
		// how it is reached; on a desktop the sidebar carries it too.
		{
			id: 'go:graph',
			label: 'Cluster graph',
			hint: 'view',
			icon: WaypointsIcon,
			keywords: 'graph map topology links dependencies visualise diagram',
			run: () => void goto(resolve('/graph'))
		},
		...contextCommands,
		...THEME_MODES.map((option) => ({
			id: `theme:${option}`,
			label: THEME_COMMANDS[option].label,
			hint: theme.preference === option ? 'current' : undefined,
			icon: THEME_COMMANDS[option].icon,
			keywords: THEME_COMMANDS[option].keywords,
			run: () => theme.set(option)
		}))
	]);

	/**
	 * Every token has to match, so "dark theme" narrows rather than widens.
	 * Deliberately not fuzzy: a command runs on Enter, and a loose match is how
	 * you change the theme while trying to open a pod. From the start of a word,
	 * then: "po" is in "topology", and `:po` has to mean pods.
	 */
	const words = (text: string) => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')}`;
	const commandResults = $derived(
		tokens.length
			? commands.filter(({ label, keywords }) => {
					const haystack = words(`${label} ${keywords}`);
					return tokens.every((token) => haystack.includes(words(token)));
				})
			: []
	);

	let objects = $state<KubeObject[]>([]);
	let searching = $state(false);

	/**
	 * Live name completion for the targeted kind.
	 *
	 * Listed and filtered client-side rather than through a field selector: the
	 * apiserver only matches `metadata.name` exactly, which is useless for
	 * completion — you would have to know the name to find it.
	 */
	$effect(() => {
		const resource = targetKind;
		const needle = rest.toLowerCase();

		if (!open || !resource || !needle) {
			objects = [];
			searching = false;
			return;
		}

		let cancelled = false;
		searching = true;

		// Debounced: a keystroke should not cost a list call.
		const timer = setTimeout(() => {
			transport
				.list(gvrOf(resource), {
					format: 'object',
					limit: 500,
					namespace: resource.namespaced ? app.namespace || undefined : undefined
				})
				.then((result) => {
					if (cancelled) return;
					objects = (result as ListResult).items
						.filter((o) => o.metadata.name.toLowerCase().includes(needle))
						.slice(0, 8);
				})
				.catch(() => {
					if (!cancelled) objects = [];
				})
				.finally(() => {
					if (!cancelled) searching = false;
				});
		}, 180);

		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	});

	function dismiss() {
		open = false;
		query = '';
		objects = [];
	}

	function openKind(resource: ApiResource) {
		dismiss();
		void goto(resourceListHref(gvrOf(resource)));
	}

	function openNamespace(namespace: string) {
		// Read before dismissing: `targetKind` derives from the query, and
		// `dismiss()` clears it — reading it afterwards yields undefined and the
		// navigation silently never happens.
		const kind = targetKind;

		app.setNamespace(namespace);
		dismiss();

		// With a kind in hand this is "show me that kind, there"; on its own it is
		// just a scope change, and the current view re-reads it.
		if (kind) void goto(resourceListHref(gvrOf(kind)));
	}

	function runCommand(command: PaletteCommand) {
		dismiss();
		command.run();
	}

	function openObject(resource: ApiResource, object: KubeObject) {
		dismiss();
		void goto(resourceDetailHref(gvrOf(resource), object.metadata.name, object.metadata.namespace));
	}

	/** What you would type at the prompt to get here: the shortest alias. */
	function alias(r: ApiResource): string {
		return r.shortNames?.length
			? [...r.shortNames].sort((a, b) => a.length - b.length)[0]
			: r.resource;
	}

	/**
	 * With nothing typed, the prompt offers what is switched most: the scope.
	 * Namespaces you are likely to want first — the current one, then the
	 * alphabet — and the contexts, when there is more than one to be in.
	 */
	const scopeNamespaces = $derived(
		[ALL_NAMESPACES, ...app.namespaces].filter((n) => n !== app.namespace).slice(0, 7)
	);
</script>

{#snippet body()}
	<Command.Input bind:value={query} placeholder="po · po kube-system · ks flux-system" />
	<Command.List class="max-h-none flex-1">
		{#if !query.trim()}
			{#if favourites.length}
				<Command.Group heading="pinned">
					{#each favourites as resource (gvrKey(resource))}
						<Command.Item value={gvrKey(resource)} onSelect={() => openKind(resource)}>
							<StarIcon class="fill-current" />
							<span class="flex-1 truncate">{resource.kind}</span>
							<span class="shrink-0 text-xs text-muted-foreground">:{alias(resource)}</span>
						</Command.Item>
					{/each}
				</Command.Group>
			{/if}
			{#if app.namespaces.length}
				<Command.Group heading="namespace · now {app.namespace || 'all'}">
					{#each scopeNamespaces as namespace (namespace)}
						<Command.Item
							value={`ns:${namespace || '__all'}`}
							onSelect={() => openNamespace(namespace)}
						>
							<LayersIcon />
							<span class="flex-1 truncate">{namespace || 'all namespaces'}</span>
						</Command.Item>
					{/each}
				</Command.Group>
			{/if}
			{#if contextCommands.length > 1}
				<Command.Group heading="context">
					{#each contextCommands as command (command.id)}
						{@const Icon = command.icon}
						<Command.Item value={command.id} onSelect={() => runCommand(command)}>
							<Icon />
							<span class="flex-1 truncate">{command.label}</span>
							<span class="shrink-0 text-xs text-muted-foreground">{command.hint}</span>
						</Command.Item>
					{/each}
				</Command.Group>
			{/if}
		{:else}
			{#if !namespaceResults.length && !kindResults.length && !objects.length && !commandResults.length && !searching}
				<Command.Empty>Nothing matches.</Command.Empty>
			{/if}

			{#if namespaceResults.length}
				<Command.Group
					heading={targetKind ? `${targetKind.kind.toLowerCase()} in namespace` : 'namespace'}
				>
					{#each namespaceResults as namespace (namespace)}
						<Command.Item value={`ns:${namespace}`} onSelect={() => openNamespace(namespace)}>
							<LayersIcon />
							<span class="flex-1 truncate">{namespace}</span>
							{#if namespace === app.namespace}
								<span class="text-xs text-muted-foreground">current</span>
							{/if}
						</Command.Item>
					{/each}
					{#if app.namespace !== ALL_NAMESPACES && !targetKind}
						<Command.Item value="ns:__all" onSelect={() => openNamespace(ALL_NAMESPACES)}>
							<LayersIcon />
							<span class="flex-1 truncate">All namespaces</span>
						</Command.Item>
					{/if}
				</Command.Group>
			{/if}

			{#if targetKind}
				<Command.Group heading={targetKind.kind}>
					{#if searching && !objects.length}
						<div class="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
							<Spinner /> Searching…
						</div>
					{/if}
					{#each objects as object (object.metadata.uid ?? object.metadata.name)}
						<Command.Item
							value={`obj:${object.metadata.namespace ?? ''}/${object.metadata.name}`}
							onSelect={() => openObject(targetKind, object)}
						>
							<BoxIcon />
							<span class="flex-1 truncate">{object.metadata.name}</span>
							{#if object.metadata.namespace}
								<span class="truncate text-xs text-muted-foreground">
									{object.metadata.namespace}
								</span>
							{/if}
						</Command.Item>
					{/each}
				</Command.Group>
			{/if}

			{#if commandResults.length}
				<Command.Group heading="command">
					{#each commandResults as command (command.id)}
						{@const Icon = command.icon}
						<Command.Item value={command.id} onSelect={() => runCommand(command)}>
							<Icon />
							<span class="flex-1 truncate">{command.label}</span>
							{#if command.hint}
								<span class="text-xs text-muted-foreground">{command.hint}</span>
							{/if}
						</Command.Item>
					{/each}
				</Command.Group>
			{/if}

			{#if kindResults.length}
				<Command.Group heading="kind">
					{#each kindResults as resource (gvrKey(resource))}
						<Command.Item value={gvrKey(resource)} onSelect={() => openKind(resource)}>
							<span class="flex-1 truncate">{resource.kind}</span>
							<span class="hidden truncate text-xs text-muted-foreground sm:inline">
								{resource.group || 'core'}/{resource.version}
							</span>
							<span class="shrink-0 text-xs text-muted-foreground">:{alias(resource)}</span>
						</Command.Item>
					{/each}
				</Command.Group>
			{/if}
		{/if}
	</Command.List>
{/snippet}

<!--
	Two containers, one body. On a phone a bottom sheet — the k9s `:pods` prompt
	translated, and the only position where the keyboard does not cover the list.
	On a desktop the familiar ⌘K dialog, near the top of the viewport, where the
	mouse and the eye already are.
-->
{#if media.desktop}
	<Command.Dialog
		bind:open
		shouldFilter={false}
		title="Go to"
		description="A type, a namespace, or a type followed by a name"
		class="max-h-[60vh]"
	>
		{@render body()}
	</Command.Dialog>
{:else}
	<Drawer.Root bind:open>
		<Drawer.Content>
			<Drawer.Header class="sr-only">
				<Drawer.Title>Go to</Drawer.Title>
				<Drawer.Description class="sr-only">
					A type, a namespace, or a type followed by a name
				</Drawer.Description>
			</Drawer.Header>

			<Command.Root shouldFilter={false} class="h-[60vh]">
				{@render body()}
			</Command.Root>
		</Drawer.Content>
	</Drawer.Root>
{/if}
