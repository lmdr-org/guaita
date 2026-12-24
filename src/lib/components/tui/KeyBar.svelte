<script module lang="ts">
	export type KeyAction = {
		/** The key that runs it on a keyboard, printed on the cap. */
		key: string;
		label: string;
		run: () => void;
	};
</script>

<script lang="ts">
	import XIcon from '@lucide/svelte/icons/x';

	/**
	 * The k9s hint row, made pressable.
	 *
	 * In a terminal the hints are a legend for keys you already have. On a phone
	 * there are no keys, so the legend becomes the keyboard: each cap is a
	 * target, and the letter on it is still the shortcut on a desktop — one
	 * row teaches both.
	 */
	type Props = {
		/** What the actions apply to: the row under the cursor. */
		subject: string;
		detail?: string;
		actions: KeyAction[];
		onclose: () => void;
		class?: string;
	};
	let { subject, detail, actions, onclose, class: className }: Props = $props();
</script>

<div
	role="toolbar"
	aria-label="Actions for {subject}"
	class={[
		'keybar border-t-2 border-primary bg-popover px-2 pt-2 pb-2 shadow-[0_-12px_24px_-12px_rgb(0_0_0/0.5)]',
		className
	]}
>
	<div class="flex items-baseline gap-2 px-1 pb-2">
		<span class="text-xs text-primary">&gt;</span>
		<span class="min-w-0 flex-1 truncate text-sm font-semibold">{subject}</span>
		{#if detail}<span class="shrink-0 text-xs text-muted-foreground">{detail}</span>{/if}
		<button
			type="button"
			onclick={onclose}
			aria-label="Close (Esc)"
			class="-my-2 -mr-1 flex size-9 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
		>
			<XIcon class="size-4" />
		</button>
	</div>
	<div class="flex gap-1.5 overflow-x-auto">
		{#each actions as action (action.key)}
			<button
				type="button"
				onclick={action.run}
				class="flex h-11 min-w-0 flex-1 basis-0 flex-col items-center justify-center gap-0.5 rounded-[2px] border border-b-2 border-rule bg-card px-2 transition-colors hover:border-primary active:translate-y-px active:border-b active:bg-primary active:text-primary-foreground md:max-w-32"
			>
				<span class="text-xs leading-none font-bold text-primary">{action.key}</span>
				<span class="truncate text-[0.6875rem] leading-none">{action.label}</span>
			</button>
		{/each}
	</div>
</div>

<style>
	/* One step, from below: the dock's own direction. */
	.keybar {
		animation: keybar-in 140ms cubic-bezier(0.2, 0.9, 0.3, 1);
	}

	@keyframes keybar-in {
		from {
			translate: 0 100%;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.keybar {
			animation: none;
		}
	}
</style>
