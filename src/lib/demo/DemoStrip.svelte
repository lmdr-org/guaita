<script lang="ts">
	import { resolve } from '$app/paths';
	import { getTransport } from '$lib/transport';
	import { DEMO_ONLY, leaveDemo } from './mode';
	import { DemoProgress } from './progress.svelte';

	/**
	 * On every screen of the demo, under the status line.
	 *
	 * A screenshot of this application says whether a cluster is healthy. One
	 * taken here must not be taken for a real one, so the line never goes away.
	 */
	const progress = new DemoProgress(getTransport());
	$effect(() => progress.follow());
</script>

<!-- The safe area on the outside, the padding within: on one element the first
     would replace the second. -->
<div class="shrink-0 border-b border-rule bg-muted/50 safe-x text-xs">
	<div class="flex min-h-8 items-center gap-2 px-3">
		<span class="font-bold text-primary">demo</span>
		<span class="min-w-0 flex-1 truncate text-muted-foreground">
			invented cluster{#if progress.playing}
				<a
					href="{resolve('/')}#to-find"
					class="relative ml-2 text-foreground underline after:absolute after:-inset-3 hover:text-primary"
				>
					{progress.repaired.length}/{progress.faults.length} repaired
				</a>
			{/if}
		</span>
		{#if !DEMO_ONLY}
			<button
				type="button"
				onclick={() => leaveDemo(resolve('/'))}
				class="relative shrink-0 px-1 font-semibold text-foreground after:absolute after:-inset-2 hover:text-primary"
			>
				leave
			</button>
		{/if}
	</div>
</div>
