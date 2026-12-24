<script module lang="ts">
	export type ScopeItem = {
		value: string;
		label: string;
		/** Second line in the list: an apiserver address, a user, a count. */
		hint?: string;
	};
</script>

<script lang="ts">
	import * as Command from '$lib/components/ui/command';
	import * as Drawer from '$lib/components/ui/drawer';
	import * as Popover from '$lib/components/ui/popover';
	import { Button } from '$lib/components/ui/button';
	import { Spinner } from '$lib/components/ui/spinner';
	import { media } from '$lib/media.svelte';
	import { cn } from '$lib/utils';
	import CheckIcon from '@lucide/svelte/icons/check';
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';

	type Props = {
		/** Names the drawer and the accessible label. "Cluster", "Namespace". */
		label: string;
		/** What the trigger shows. */
		current: string;
		/** The short key printed before the value, as a status line would: `ns`. */
		prefix?: string;
		items: ScopeItem[];
		placeholder: string;
		empty: string;
		onselect: (value: string) => void;
		/** Switching cluster reloads discovery: the trigger says so. */
		busy?: boolean;
		class?: string;
	};

	let {
		label,
		current,
		prefix,
		items,
		placeholder,
		empty,
		onselect,
		busy = false,
		class: className
	}: Props = $props();

	let open = $state(false);

	/**
	 * Filtering is left to the list only above a handful of entries.
	 *
	 * A search box over three clusters is a keyboard opening on a phone for
	 * nothing, and on a drawer it costs the two rows that would have shown the
	 * answer.
	 */
	const searchable = $derived(items.length > 7);

	function choose(value: string) {
		open = false;
		onselect(value);
	}
</script>

{#snippet body()}
	{#if searchable}
		<Command.Input {placeholder} />
	{/if}
	<Command.List class="max-h-none flex-1">
		<Command.Empty>{empty}</Command.Empty>
		<Command.Group>
			{#each items as item (item.value)}
				<Command.Item value={item.value} onSelect={() => choose(item.value)}>
					<div class="flex min-w-0 flex-1 flex-col">
						<span class="truncate">{item.label}</span>
						{#if item.hint}
							<span class="truncate text-[0.6875rem] text-muted-foreground">
								{item.hint}
							</span>
						{/if}
					</div>
					{#if item.value === current || item.label === current}
						<CheckIcon class="shrink-0" aria-label="current" />
					{/if}
				</Command.Item>
			{/each}
		</Command.Group>
	</Command.List>
{/snippet}

{#snippet trigger(props: Record<string, unknown>)}
	<Button
		{...props}
		variant="ghost"
		size="sm"
		aria-label={`${label}: ${current}`}
		class={cn(
			'h-8 max-w-[42vw] min-w-0 shrink justify-start gap-1 px-1 has-data-[icon=inline-end]:pr-0.5 md:max-w-none md:gap-1.5 md:px-1.5 md:has-data-[icon=inline-end]:pr-2',
			className
		)}
	>
		{#if busy}<Spinner class="size-3 shrink-0" />{/if}
		{#if prefix}
			<span class="shrink-0 text-xs font-normal text-muted-foreground">{prefix}</span>
		{/if}
		<span class="truncate text-sm font-semibold">{current}</span>
		<ChevronDownIcon data-icon="inline-end" class="size-3.5! shrink-0 text-muted-foreground" />
	</Button>
{/snippet}

<!-- A bottom sheet is right in the thumb zone and wrong on a wide screen, where
     the control is already under the pointer: a popover anchored to it. -->
{#if media.desktop}
	<Popover.Root bind:open>
		<Popover.Trigger>
			{#snippet child({ props })}{@render trigger(props)}{/snippet}
		</Popover.Trigger>
		<Popover.Content class="w-72 p-0" align="start">
			<Command.Root class={searchable ? 'h-72' : ''}>
				{@render body()}
			</Command.Root>
		</Popover.Content>
	</Popover.Root>
{:else}
	<Drawer.Root bind:open>
		<Drawer.Trigger>
			{#snippet child({ props })}{@render trigger(props)}{/snippet}
		</Drawer.Trigger>
		<Drawer.Content>
			<Drawer.Header class="pb-0">
				<Drawer.Title>{label}</Drawer.Title>
				<Drawer.Description class="sr-only">Select the active {label}</Drawer.Description>
			</Drawer.Header>
			<Command.Root class={searchable ? 'h-[55vh]' : 'max-h-[55vh]'}>
				{@render body()}
			</Command.Root>
		</Drawer.Content>
	</Drawer.Root>
{/if}
