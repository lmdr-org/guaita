<script lang="ts">
	import { Handle, Position, type NodeProps } from '@xyflow/svelte';
	import { toneClass } from '$lib/kube/health';
	import { getGraphFocus } from '$lib/graph/focus.svelte';
	import type { ResourceNodeData } from '$lib/graph/layout';

	let { id, data }: NodeProps = $props();

	const focus = getGraphFocus();

	/**
	 * Dimmed rather than hidden.
	 *
	 * What is *not* connected still says something — how big the rest is, where
	 * this sits inside it. Removing it would make every hover redraw the graph
	 * and lose the reader's place.
	 */
	const lit = $derived(focus?.nodeLit(id) ?? true);
	const active = $derived(focus?.isActive(id) ?? false);

	const { node, direction, isRoot } = $derived(data as ResourceNodeData);

	// Handles follow the layout direction, or every edge leaves from the wrong
	// side and the diagram reads as a tangle rather than as a flow.
	const target = $derived(direction === 'TB' ? Position.Top : Position.Left);
	const source = $derived(direction === 'TB' ? Position.Bottom : Position.Right);
</script>

<!-- `nodrag` on nothing: the whole card is the drag handle. The click that
     opens the drawer is wired on the flow, not here, so that a drag never
     counts as a tap. -->
<div
	class={[
		'flex h-full w-full flex-col justify-center gap-0.5 rounded-md border px-2.5 py-1.5 shadow-sm transition-opacity',
		node.missing
			? 'border-dashed border-destructive bg-destructive/5'
			: 'border-border bg-card hover:border-ring',
		// A ring rather than a fill: the node already carries its health in its
		// dot and its label, and repainting the card would overwrite exactly the
		// thing the reader came for.
		(isRoot || active) && 'ring-2 ring-ring ring-offset-1 ring-offset-background',
		!lit && 'opacity-25'
	]}
>
	<div class="flex items-center gap-1.5">
		<span
			class={[
				'size-1.5 shrink-0 rounded-full',
				node.missing ? 'bg-destructive' : toneClass(node.health.tone).replace('text-', 'bg-')
			]}
		></span>
		<span
			class="truncate text-[0.625rem] font-medium tracking-wide text-muted-foreground uppercase"
		>
			{node.kind}
		</span>
	</div>

	<span class="truncate text-xs leading-tight font-medium" title={node.name}>{node.name}</span>

	{#if node.missing}
		<span class="truncate text-[0.625rem] text-destructive">referenced, not found</span>
	{:else if node.health.label}
		<span class={['truncate text-[0.625rem]', toneClass(node.health.tone)]}>
			{node.health.label}
		</span>
	{/if}
</div>

<!-- Hidden rather than absent: SvelteFlow needs a handle to anchor an edge to,
     but this graph is a picture of what exists, not something to wire up. -->
<Handle type="target" position={target} isConnectable={false} style="opacity: 0" />
<Handle type="source" position={source} isConnectable={false} style="opacity: 0" />
