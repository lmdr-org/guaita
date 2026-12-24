<script lang="ts">
	import { getTransport } from '$lib/transport';
	import { DemoProgress } from './progress.svelte';

	/**
	 * What there is to find, on the demo's home screen.
	 *
	 * Clues and not links: finding the cause with the application is the point,
	 * and the list below this one already leads to every symptom.
	 */
	const progress = new DemoProgress(getTransport());
	$effect(() => progress.follow());

	const done = $derived(progress.repaired.length === progress.faults.length);
</script>

{#if progress.playing}
	<section id="to-find" class="pane scroll-mt-4 pt-3" aria-label="To find in the demo">
		<h2 class="pane-title">
			to find
			<span class="font-normal text-muted-foreground">
				[{progress.repaired.length}/{progress.faults.length}]
			</span>
		</h2>
		<p class="px-3 pt-1 pb-2 text-xs text-muted-foreground">
			{#if done}
				<span class="font-bold text-success">all repaired</span> · reload the page to break it again.
			{:else}
				This cluster obeys: correct a manifest, scale, restart or delete, and it reacts as a real
				one would.
			{/if}
		</p>
		<ul class="pb-2">
			{#each progress.faults as fault (fault.id)}
				{@const repaired = progress.repaired.includes(fault.id)}
				<li class="flex items-baseline gap-2 px-3 py-1 text-xs">
					<span
						class={[
							'size-2 shrink-0 translate-y-1.5 self-start',
							repaired ? 'bg-success' : 'border border-muted-foreground'
						]}
						aria-hidden="true"
					></span>
					<span class="min-w-0">
						<span class={repaired ? 'text-muted-foreground' : 'text-foreground'}>{fault.clue}</span>
						{#if repaired}
							<span class="block"
								><span class="font-bold text-success">repaired</span> · {fault.answer}</span
							>
						{/if}
					</span>
				</li>
			{/each}
		</ul>
	</section>
{/if}
