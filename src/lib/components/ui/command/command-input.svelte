<script lang="ts">
	import { Command as CommandPrimitive } from "bits-ui";
	import * as InputGroup from "$lib/components/ui/input-group/index.js";
	import { cn } from "$lib/utils.js";

	let {
		ref = $bindable(null),
		class: className,
		value = $bindable(""),
		...restProps
	}: CommandPrimitive.InputProps = $props();
</script>

<div data-slot="command-input-wrapper">
	<InputGroup.Root class="h-11 border-x-0 border-t-0 border-b-rule">
		<CommandPrimitive.Input
			{value}
			data-slot="command-input"
			class={cn(
				"w-full text-sm outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
				className
			)}
			{...restProps}
		>
			{#snippet child({ props })}
				<InputGroup.Input {...props} bind:value bind:ref />
			{/snippet}
		</CommandPrimitive.Input>
		<!-- The k9s prompt character. Typed text follows it the way a command
		     follows `:` at the bottom of a terminal. -->
		<InputGroup.Addon>
			<span aria-hidden="true" class="text-base font-semibold text-primary">:</span>
		</InputGroup.Addon>
	</InputGroup.Root>
</div>
