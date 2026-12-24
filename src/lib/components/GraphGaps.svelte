<script lang="ts">
	import type { ClusterGraph } from '$lib/stores/graph.svelte';

	type Props = {
		cluster: ClusterGraph;
		/** Old ReplicaSets the graph left out. */
		retired?: number;
	};
	let { cluster, retired = 0 }: Props = $props();

	/**
	 * What the picture does not show, in words.
	 *
	 * A diagram has no way of its own to say "I did not look": a missing line
	 * reads as a missing link.
	 */
	const gaps = $derived([
		...(cluster.skipped.length
			? [`Not included: ${cluster.skipped.join(', ')} — not permitted, or no answer.`]
			: []),
		...(cluster.confined.length
			? [
					`Read in this namespace only: ${cluster.confined.join(', ')}. The chain may go on outside it.`
				]
			: []),
		...(cluster.truncated.length
			? [`Too many to read in full: ${cluster.truncated.join(', ')}. Some links may be missing.`]
			: []),
		...(retired
			? [`${retired} old ${retired === 1 ? 'revision' : 'revisions'} at zero replicas not drawn.`]
			: [])
	]);
</script>

{#each gaps as gap (gap)}
	<p class="shrink-0 text-xs text-muted-foreground">{gap}</p>
{/each}
