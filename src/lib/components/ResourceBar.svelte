<script lang="ts">
	import { against } from '$lib/kube/resources';

	/**
	 * Usage against its two budgets, on one line.
	 *
	 * The request and the limit are not two independent percentages: the request
	 * is what the scheduler promised, the limit is where the kernel intervenes.
	 * Drawing them as two ticks on the same track shows the relationship —
	 * a bar past the request tick is a pod outgrowing its reservation, a bar
	 * near the limit tick is one about to be throttled or killed.
	 *
	 * Two numbers in a parenthesis, which is what this replaces, said the same
	 * thing while making the reader do the comparison in their head.
	 */
	type Props = {
		label: string;
		/** Already formatted: cores and bytes read differently. */
		used: string;
		usedValue: number;
		request: number;
		limit: number;
		formatBudget: (n: number) => string;
	};
	let { label, used, usedValue, request, limit, formatBudget }: Props = $props();

	const ofRequest = $derived(against(usedValue, request));
	const ofLimit = $derived(against(usedValue, limit));

	/**
	 * The track spans the limit when there is one, otherwise twice the request —
	 * so a pod at its request sits halfway and has visible room to grow.
	 */
	const span = $derived(limit > 0 ? limit : request > 0 ? request * 2 : usedValue || 1);
	const fill = $derived(Math.min(100, (usedValue / span) * 100));
	const requestTick = $derived(request > 0 ? Math.min(100, (request / span) * 100) : undefined);

	/** Amber past the request, red near the limit: the two thresholds that matter. */
	const ink = $derived(
		ofLimit !== undefined && ofLimit >= 90
			? 'var(--destructive)'
			: ofRequest !== undefined && ofRequest > 100
				? 'var(--warning)'
				: 'var(--meter)'
	);

	/** Cells, like every gauge in the grid; the request is the one outlined. */
	const CELLS = 24;
	const lit = $derived(usedValue > 0 ? Math.max(1, Math.round((fill / 100) * CELLS)) : 0);
	const requestCell = $derived(
		requestTick !== undefined && requestTick < 100
			? Math.min(CELLS - 1, Math.floor((requestTick / 100) * CELLS))
			: undefined
	);
</script>

<div class="flex flex-col gap-1">
	<div class="flex items-baseline justify-between gap-2">
		<span class="text-muted-foreground">{label}</span>
		<span class="font-medium tabular-nums">{used}</span>
	</div>

	<div class="flex h-2.5 gap-[2px]" aria-hidden="true">
		{#each { length: CELLS }, i (i)}
			<!-- The reservation is outlined rather than drawn as a second bar: it is
			     a threshold on this scale, not a quantity of its own. -->
			<span
				class="min-w-0 flex-1"
				style:background={i < lit ? ink : 'var(--ghost)'}
				style:box-shadow={i === requestCell ? 'inset 0 0 0 1px var(--foreground)' : undefined}
				title={i === requestCell ? 'request' : undefined}
			></span>
		{/each}
	</div>

	<p class="text-[0.92em] text-muted-foreground tabular-nums">
		{#if request > 0}
			{ofRequest}% of {formatBudget(request)} requested
		{:else}
			no request
		{/if}
		{#if limit > 0}
			· {ofLimit}% of {formatBudget(limit)} limit
		{:else}
			· no limit
		{/if}
	</p>
</div>
