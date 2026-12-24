<script lang="ts" generics="T">
	import type { Snippet } from 'svelte';

	type Props = {
		items: T[];
		row: Snippet<[T, number]>;
		/** Row height in pixels. Fixed: that is what makes the maths trivial. */
		rowHeight?: number;
		/** Rows rendered off-screen on either side. */
		overscan?: number;
		class?: string;
		empty?: Snippet;
	};

	let { items, row, rowHeight = 64, overscan = 6, class: className, empty }: Props = $props();

	let viewport = $state<HTMLElement | null>(null);
	let scrollTop = $state(0);
	let viewportHeight = $state(0);

	// Three thousand pods on an old Android phone means three thousand DOM
	// nodes and an interface that stops responding. We render only the visible
	// window.
	const start = $derived(Math.max(0, Math.floor(scrollTop / rowHeight) - overscan));
	const count = $derived(Math.ceil(viewportHeight / rowHeight) + overscan * 2);
	const visible = $derived(items.slice(start, start + count));

	function onScroll(event: Event) {
		scrollTop = (event.currentTarget as HTMLElement).scrollTop;
	}

	/**
	 * Brings a row into view — the keyboard cursor moving past the edge. Only
	 * scrolls when the row is actually out of sight, so a cursor stepping
	 * through visible rows leaves the page still.
	 */
	export function scrollToIndex(index: number): void {
		if (!viewport) return;
		const top = index * rowHeight;
		if (top < viewport.scrollTop) viewport.scrollTop = top;
		else if (top + rowHeight > viewport.scrollTop + viewportHeight)
			viewport.scrollTop = top + rowHeight - viewportHeight;
	}

	// Changing collection has to scroll back to the top: staying at 4,000px in
	// a list that now holds twelve items shows an empty screen.
	$effect(() => {
		items.length;
		if (viewport && scrollTop > items.length * rowHeight) viewport.scrollTop = 0;
	});
</script>

<div
	bind:this={viewport}
	onscroll={onScroll}
	bind:clientHeight={viewportHeight}
	class={['relative flex-1 overflow-x-hidden overflow-y-auto no-scroll-anchor', className]}
>
	{#if items.length === 0 && empty}
		{@render empty()}
	{:else}
		<div style:height="{items.length * rowHeight}px" class="relative">
			<div style:transform="translateY({start * rowHeight}px)" class="absolute inset-x-0 top-0">
				{#each visible as item, i (start + i)}
					<div style:height="{rowHeight}px">
						{@render row(item, start + i)}
					</div>
				{/each}
			</div>
		</div>
	{/if}
</div>
