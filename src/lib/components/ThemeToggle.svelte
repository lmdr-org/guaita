<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { theme } from '$lib/theme.svelte';
	import { cn } from '$lib/utils';
	import MonitorIcon from '@lucide/svelte/icons/monitor';
	import MoonIcon from '@lucide/svelte/icons/moon';
	import SunIcon from '@lucide/svelte/icons/sun';

	type Props = { class?: string };
	let { class: className }: Props = $props();

	const LABELS = { light: 'Light', dark: 'Dark', system: 'Follow the system' } as const;

	const label = $derived(LABELS[theme.preference]);
</script>

<!--
	One tap, three states. The icon shows the *preference*, not the resolved
	mode: on a phone set to dark, "system" and "dark" render identically, and a
	control that cannot tell you which of the two you are in is a control you
	stop trusting.
-->
<Button
	variant="ghost"
	size="icon"
	class={cn('size-8', className)}
	title={`Theme: ${label}`}
	aria-label={`Theme: ${label}. Change it.`}
	onclick={() => theme.cycle()}
>
	{#if theme.preference === 'system'}
		<MonitorIcon />
	{:else if theme.preference === 'dark'}
		<MoonIcon />
	{:else}
		<SunIcon />
	{/if}
</Button>
