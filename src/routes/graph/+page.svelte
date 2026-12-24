<script lang="ts">
	import ResourceGraph from '$lib/components/ResourceGraph.svelte';
	import GraphDrawer from '$lib/components/GraphDrawer.svelte';
	import GraphGaps from '$lib/components/GraphGaps.svelte';
	import * as Alert from '$lib/components/ui/alert';
	import * as ToggleGroup from '$lib/components/ui/toggle-group';
	import { Button } from '$lib/components/ui/button';
	import { Skeleton } from '$lib/components/ui/skeleton';
	import type { GraphNode, GroupBy } from '$lib/kube/graph';
	import { ClusterGraph } from '$lib/stores/graph.svelte';
	import { getAppState } from '$lib/stores/context';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';

	const app = getAppState();
	const cluster = new ClusterGraph(app);

	let groupBy = $state<GroupBy>('namespace');
	let selected = $state<GraphNode | undefined>(undefined);

	/**
	 * Beyond this the picture stops being one.
	 *
	 * Not a performance ceiling — SvelteFlow handles more — but a legibility
	 * one: past a few hundred boxes nobody is reading a diagram any more, they
	 * are looking at texture. The view says how many it left out and points at
	 * the namespace picker, which is the actual answer.
	 */
	const MAX_NODES = 400;

	$effect(() => {
		void [app.namespace, app.epoch];
		void cluster.load(app.namespace || undefined);
	});

	const graph = $derived(cluster.build(groupBy, MAX_NODES));

	const GROUPINGS: Array<{ value: GroupBy; label: string }> = [
		{ value: 'namespace', label: 'Namespace' },
		{ value: 'node', label: 'Node' },
		{ value: 'none', label: 'None' }
	];
</script>

<svelte:head><title>Graph — Guaita</title></svelte:head>

<div class="flex min-h-0 flex-1 flex-col">
	<div class="flex shrink-0 flex-wrap items-center gap-2 p-3 pb-2">
		<h1 class="text-xl leading-tight font-bold text-primary">graph</h1>
		<span class="text-xs text-muted-foreground">
			{app.namespace || 'all namespaces'}
			{#if cluster.status === 'ready'}
				· {graph.nodes.length} nodes · {graph.edges.length} links
			{/if}
		</span>

		<div class="ml-auto flex items-center gap-2">
			<ToggleGroup.Root
				type="single"
				variant="outline"
				size="sm"
				value={groupBy}
				onValueChange={(value) => value && (groupBy = value as GroupBy)}
			>
				{#each GROUPINGS as option (option.value)}
					<ToggleGroup.Item value={option.value} class="px-2 text-xs">
						{option.label}
					</ToggleGroup.Item>
				{/each}
			</ToggleGroup.Root>

			<Button
				variant="ghost"
				size="icon"
				aria-label="Reload"
				disabled={cluster.status === 'loading'}
				onclick={() => cluster.load(app.namespace || undefined)}
			>
				<RefreshCwIcon class={cluster.status === 'loading' ? 'animate-spin' : undefined} />
			</Button>
		</div>
	</div>

	{#if graph.omitted > 0 || cluster.skipped.length || cluster.confined.length || cluster.truncated.length || graph.retired}
		<div class="flex flex-col gap-2 px-3 pb-2">
			{#if graph.omitted > 0}
				<Alert.Root>
					<TriangleAlertIcon />
					<Alert.Title>
						Showing {graph.nodes.length} of {graph.nodes.length + graph.omitted} objects
					</Alert.Title>
					<Alert.Description>
						What is broken comes first, with everything above it. Pick a namespace in the header to
						see the rest.
					</Alert.Description>
				</Alert.Root>
			{/if}
			<GraphGaps {cluster} retired={graph.retired} />
		</div>
	{/if}

	<div class="min-h-0 flex-1 px-3 pb-3">
		{#if cluster.status === 'error'}
			<Alert.Root variant="destructive">
				<TriangleAlertIcon />
				<Alert.Title>Cannot draw the graph</Alert.Title>
				<Alert.Description>{cluster.error}</Alert.Description>
			</Alert.Root>
		{:else if cluster.status !== 'ready' && !graph.nodes.length}
			<Skeleton class="h-full w-full" />
		{:else if !graph.nodes.length}
			<div class="flex h-full items-center justify-center text-sm text-muted-foreground">
				Nothing to draw in {app.namespace || 'this cluster'}.
			</div>
		{:else}
			<div class="h-full overflow-hidden rounded-md border">
				<ResourceGraph {graph} onselect={(node) => (selected = node)} />
			</div>
		{/if}
	</div>
</div>

<GraphDrawer node={selected} onclose={() => (selected = undefined)} />
