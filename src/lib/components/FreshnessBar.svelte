<script lang="ts">
	import type { WatchStatus } from '$lib/stores/watch.svelte';
	import { Button } from '$lib/components/ui/button';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import PauseIcon from '@lucide/svelte/icons/pause';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';

	type Props = { status: WatchStatus; error?: string; onretry?: () => void };
	let { status, error, onretry }: Props = $props();

	// The rule: never let frozen data look fresh. A visible banner beats a
	// discreet icon — this is the information people act on when they decide to
	// restart a production deployment.
	const shown = $derived(status === 'reconnecting' || status === 'stale' || status === 'error');

	const message = $derived(
		status === 'stale'
			? 'Paused in the background — the data on screen is stale.'
			: status === 'reconnecting'
				? 'Reconnecting — the data on screen is stale.'
				: (error ?? 'Stream interrupted.')
	);
</script>

{#if shown}
	<div
		role="status"
		class="flex items-center gap-2 border-b border-current/20 bg-warning/15 px-3 py-2 text-xs text-warning"
	>
		{#if status === 'stale'}
			<PauseIcon class="size-3.5 shrink-0" />
		{:else if status === 'error'}
			<TriangleAlertIcon class="size-3.5 shrink-0" />
		{:else}
			<RefreshCwIcon class="size-3.5 shrink-0 animate-spin" />
		{/if}
		<span class="min-w-0 flex-1 truncate">{message}</span>
		{#if onretry}
			<Button variant="ghost" size="sm" class="h-6 px-2 text-xs" onclick={onretry}>
				Reprendre
			</Button>
		{/if}
	</div>
{/if}
