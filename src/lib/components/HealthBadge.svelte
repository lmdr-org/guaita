<script lang="ts">
	import type { Health, Tone } from '$lib/kube/health';
	import { cn } from '$lib/utils';

	type Props = {
		health: Health;
		class?: string;
		showLabel?: boolean;
		/** On the reverse-video cursor row: every ink turns to the cursor's own. */
		inverted?: boolean;
	};
	let { health, class: className, showLabel = true, inverted = false }: Props = $props();

	// A single lit cell and the status printed in the same ink, the way k9s
	// colours a row by its state. Never the cell alone: the word is what you
	// read, the colour is what you find it by.
	const cell: Record<Tone, string> = {
		ok: 'bg-success',
		progressing: 'bg-progressing',
		warn: 'bg-warning',
		error: 'bg-destructive',
		unknown: 'bg-muted-foreground/50'
	};

	const text: Record<Tone, string> = {
		ok: 'text-muted-foreground',
		progressing: 'text-progressing',
		warn: 'text-warning',
		error: 'text-destructive',
		unknown: 'text-muted-foreground'
	};
</script>

<span class={cn('inline-flex min-w-0 items-center gap-1.5', className)}>
	<span
		class={cn('size-2 shrink-0', inverted ? 'bg-primary-foreground' : cell[health.tone])}
		aria-hidden="true"
	></span>
	{#if showLabel && health.label}
		<span
			class={cn(
				'truncate text-xs font-semibold',
				inverted ? 'text-primary-foreground' : text[health.tone]
			)}
		>
			{health.label}
		</span>
	{/if}
	<span class="sr-only">{health.tone}{health.detail ? ` — ${health.detail}` : ''}</span>
</span>
