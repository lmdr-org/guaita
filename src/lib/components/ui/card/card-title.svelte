<script lang="ts">
	import { cn, type WithElementRef } from "$lib/utils.js";
	import type { HTMLAttributes } from "svelte/elements";

	let {
		ref = $bindable(null),
		class: className,
		children,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLDivElement>> = $props();
</script>

<div
	bind:this={ref}
	data-slot="card-title"
	class={cn(
		// Set into the top rule, the way a TUI pane prints its title.
		"absolute top-0 left-2.5 max-w-[calc(100%-1.25rem)] -translate-y-1/2 truncate bg-card px-1.5 text-[0.8125rem] leading-5 font-semibold text-primary",
		className
	)}
	{...restProps}
>
	{@render children?.()}
</div>
