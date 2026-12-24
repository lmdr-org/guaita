<script lang="ts">
	import { BaseEdge, type EdgeProps } from '@xyflow/svelte';
	import { getGraphFocus } from '$lib/graph/focus.svelte';
	import { roundedPath, type ResourceEdgeData } from '$lib/graph/layout';

	let { id, sourceX, sourceY, targetX, targetY, data, markerEnd, style }: EdgeProps = $props();

	const focus = getGraphFocus();
	const lit = $derived(focus?.edgeLit(id) ?? true);

	/**
	 * Thicker as well as brighter.
	 *
	 * Opacity alone disappears on the thin lines these are — 1.5px at half
	 * strength reads as absent rather than as secondary — so the ones that
	 * matter gain weight at the same time.
	 */
	const emphasis = $derived(
		focus?.dimming ? (lit ? 'stroke-width: 2.5; opacity: 1;' : 'opacity: 0.15;') : ''
	);

	/**
	 * Dagre's route, re-anchored to the handles the flow actually draws from.
	 *
	 * The two ends come from SvelteFlow because it knows where the handles are;
	 * everything between comes from dagre because it is the only party that
	 * knows what the line has to get around. Built-in edge types use neither —
	 * they join the handles directly, which is what drew a HelmRelease straight
	 * through the Deployment and the ReplicaSet standing between it and a pod.
	 */
	const path = $derived(
		roundedPath([
			{ x: sourceX, y: sourceY },
			...((data as ResourceEdgeData | undefined)?.waypoints ?? []),
			{ x: targetX, y: targetY }
		])
	);
</script>

<BaseEdge {path} {markerEnd} style={`${style ?? ''} ${emphasis}`} />
