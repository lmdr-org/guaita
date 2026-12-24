<script lang="ts">
	/**
	 * A single ratio against a limit, drawn as a row of terminal cells.
	 *
	 * Not a chart: no axis, no legend, no tooltip — the value is printed next to
	 * it. Cells rather than a smooth bar because that is how a TUI draws a
	 * gauge, and because unlit cells are drawn too: an empty meter still shows
	 * its whole scale, so "nearly nothing" never looks like "not measured".
	 *
	 * The lit cells carry severity (accent → warning → failure) by threshold,
	 * not by gradient: a meter that shifts hue continuously gives no moment
	 * where the reader knows something changed.
	 */
	type Props = {
		label: string;
		/** Already formatted, e.g. `3.2 / 8 cores`. */
		value: string;
		/** 0..1. Values above 1 are clamped for the cells but kept in the label. */
		ratio: number;
		/** Second, dimmer mark on the same scale — requests behind usage. */
		secondaryRatio?: number;
		secondaryLabel?: string;
		/** Number of cells. The scale is fixed, so two meters compare by eye. */
		cells?: number;
		/** Hides the label row, for callers that print their own. */
		bare?: boolean;
		class?: string;
	};

	let {
		label,
		value,
		ratio,
		secondaryRatio,
		secondaryLabel,
		cells = 24,
		bare = false,
		class: className
	}: Props = $props();

	const clamp = (n: number) => Math.max(0, Math.min(1, n));

	// Anything above zero lights at least one cell: 0.4% is not nothing.
	const lit = $derived(ratio > 0 ? Math.max(1, Math.round(clamp(ratio) * cells)) : 0);
	const reserved = $derived(
		secondaryRatio === undefined ? 0 : Math.round(clamp(secondaryRatio) * cells)
	);

	const tone = $derived(ratio >= 0.9 ? 'danger' : ratio >= 0.75 ? 'warn' : 'ok');
	const ink = $derived(
		tone === 'danger' ? 'var(--destructive)' : tone === 'warn' ? 'var(--warning)' : 'var(--meter)'
	);
</script>

<div class={['flex flex-col gap-1', className]}>
	{#if !bare}
		<div class="flex items-baseline justify-between gap-2 text-xs">
			<span class="truncate text-muted-foreground">{label}</span>
			<span class="shrink-0 font-semibold" style:color={tone === 'ok' ? undefined : ink}>
				{value}
			</span>
		</div>
	{/if}

	<div
		class="flex h-2.5 w-full gap-[2px]"
		role="meter"
		aria-label={label}
		aria-valuenow={Math.round(clamp(ratio) * 100)}
		aria-valuemin={0}
		aria-valuemax={100}
		aria-valuetext={secondaryLabel ? `${value}, ${secondaryLabel}` : value}
		title={secondaryLabel}
	>
		{#each { length: cells }, i (i)}
			<span
				class="min-w-0 flex-1"
				style:background={i < lit
					? ink
					: i < reserved
						? `color-mix(in oklab, ${ink} 32%, transparent)`
						: 'var(--ghost)'}
			></span>
		{/each}
	</div>
</div>
