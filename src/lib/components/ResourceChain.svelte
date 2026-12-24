<script lang="ts">
	import ResourceGraph from '$lib/components/ResourceGraph.svelte';
	import GraphDrawer from '$lib/components/GraphDrawer.svelte';
	import GraphGaps from '$lib/components/GraphGaps.svelte';
	import * as Alert from '$lib/components/ui/alert';
	import { Skeleton } from '$lib/components/ui/skeleton';
	import { CONTAINER_KINDS, FLUX_KINDS, chainAround, idOf, type GraphNode } from '$lib/kube/graph';
	import type { KubeObject } from '$lib/kube/types';
	import { ClusterGraph } from '$lib/stores/graph.svelte';
	import { getAppState } from '$lib/stores/context';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';

	type Props = { object: KubeObject };
	let { object }: Props = $props();

	const app = getAppState();
	const cluster = new ClusterGraph(app);

	let selected = $state<GraphNode | undefined>(undefined);

	/**
	 * The namespace to read, or none for all of them.
	 *
	 * A pod's chain is in its namespace, but for the Flux objects above it,
	 * which the store reads everywhere. A Flux object's chain is wherever it
	 * applied things, and that is anywhere.
	 *
	 * A string and not the object itself: the object is replaced every time the
	 * apiserver has news of it, and a crash-looping pod would otherwise have
	 * every collection listed again at each restart.
	 */
	const home = $derived(object.metadata.namespace || undefined);
	const scope = $derived(FLUX_KINDS.has(object.kind ?? '') ? undefined : home);

	/**
	 * The chain is cut out of the namespace's graph, not fetched on its own.
	 *
	 * Walking outwards from one object would mean a request per hop and a
	 * waterfall seven deep — and most of the hops are name references that can
	 * only be resolved by having the collection in hand anyway. One pass over
	 * the namespace answers every hop at once.
	 */
	$effect(() => {
		void app.epoch;
		void cluster.load(scope, home);
	});

	const rootId = $derived(idOf(object.kind ?? '', object.metadata.namespace, object.metadata.name));

	/** A machine or a namespace is a frame here, never a step in a chain. */
	const isFrame = $derived(CONTAINER_KINDS.has(object.kind ?? ''));

	// Grouped by machine, not by namespace: a chain is nearly confined to one
	// namespace, so that frame would be a box around everything and say nothing.
	// Which node each pod landed on is the part that varies — and when a
	// workload's pods are spread over two machines, the chain shows it.
	const graph = $derived(chainAround(cluster.build('node', Infinity, rootId), rootId));
</script>

<div class="flex min-h-0 flex-1 flex-col gap-2">
	{#if cluster.status === 'error'}
		<Alert.Root variant="destructive">
			<TriangleAlertIcon />
			<Alert.Title>Cannot draw the chain</Alert.Title>
			<Alert.Description>{cluster.error}</Alert.Description>
		</Alert.Root>
	{:else if cluster.status !== 'ready' && !graph.nodes.length}
		<Skeleton class="h-full min-h-48 w-full" />
	{:else if graph.nodes.length <= 1}
		<div
			class="flex min-h-48 flex-1 items-center justify-center px-6 text-center text-sm text-muted-foreground"
		>
			{#if isFrame}
				A {object.kind?.toLowerCase()} is where things are, not a step in a chain. The graph page draws
				it as a frame around them.
			{:else}
				Nothing links to this object, and it links to nothing that was fetched. Types this view does
				not read — or that RBAC withholds — will not appear here.
			{/if}
		</div>
		<GraphGaps {cluster} />
	{:else}
		<div class="min-h-48 flex-1 overflow-hidden rounded-md border">
			<ResourceGraph {graph} {rootId} onselect={(node) => (selected = node)} />
		</div>
		{#if graph.omitted}
			<p class="shrink-0 text-xs text-muted-foreground">
				{graph.omitted} more not drawn. What is broken comes first.
			</p>
		{/if}
		<GraphGaps {cluster} />
	{/if}
</div>

<GraphDrawer node={selected} onclose={() => (selected = undefined)} />
