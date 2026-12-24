<script lang="ts">
	import { Drawer as DrawerPrimitive } from "vaul-svelte";
	import { cn } from "$lib/utils.js";
	import type { WithoutChildrenOrChild } from "$lib/utils.js";
	import DrawerOverlay from "./drawer-overlay.svelte";
	import DrawerPortal from "./drawer-portal.svelte";
	import type { ComponentProps } from "svelte";

	let {
		ref = $bindable(null),
		class: className,
		portalProps,
		children,
		overlay = true,
		...restProps
	}: DrawerPrimitive.ContentProps & {
		portalProps?: WithoutChildrenOrChild<ComponentProps<typeof DrawerPortal>>;
		/**
		 * The dimmed, blurred backdrop. On by default, because a drawer that
		 * takes over the screen should say so.
		 *
		 * Turned off for a drawer that annotates what is behind it rather than
		 * replacing it — inspecting a node while still reading the graph it sits
		 * in. Pair it with `modal={false}` on the root, or the page underneath
		 * stays inert behind an overlay that is no longer drawn.
		 */
		overlay?: boolean;
	} = $props();
</script>

<DrawerPortal {...portalProps}>
	{#if overlay}
		<DrawerOverlay />
	{/if}
	<DrawerPrimitive.Content
		bind:ref
		data-slot="drawer-content"
		class={cn(
			"relative flex h-auto flex-col bg-popover p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] text-sm text-popover-foreground group/drawer-content fixed z-50 data-[vaul-drawer-direction=bottom]:border-t data-[vaul-drawer-direction=bottom]:border-primary",
			"data-[vaul-drawer-direction=top]:inset-x-0 data-[vaul-drawer-direction=top]:top-0 data-[vaul-drawer-direction=top]:mb-24 data-[vaul-drawer-direction=top]:max-h-[80vh]",
			"data-[vaul-drawer-direction=bottom]:inset-x-0 data-[vaul-drawer-direction=bottom]:bottom-0 data-[vaul-drawer-direction=bottom]:mt-24 data-[vaul-drawer-direction=bottom]:max-h-[80vh]",
			"data-[vaul-drawer-direction=right]:inset-y-0 data-[vaul-drawer-direction=right]:right-0 data-[vaul-drawer-direction=right]:w-3/4 data-[vaul-drawer-direction=right]:sm:max-w-sm",
			"data-[vaul-drawer-direction=left]:inset-y-0 data-[vaul-drawer-direction=left]:left-0 data-[vaul-drawer-direction=left]:w-3/4 data-[vaul-drawer-direction=left]:sm:max-w-sm",
			className
		)}
		{...restProps}
	>
		<div
			class="mx-auto -mt-1 mb-1 hidden h-1 w-10 shrink-0 bg-rule group-data-[vaul-drawer-direction=bottom]/drawer-content:block"
		></div>
		{@render children?.()}
	</DrawerPrimitive.Content>
</DrawerPortal>
