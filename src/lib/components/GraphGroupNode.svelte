<script lang="ts">
	import type { NodeProps } from '@xyflow/svelte';
	import { getGraphFocus } from '$lib/graph/focus.svelte';
	import type { GroupNodeData } from '$lib/graph/layout';
	import { toneClass } from '$lib/kube/health';

	let { id, data }: NodeProps = $props();

	const focus = getGraphFocus();
	// A frame has no edges of its own, so it only ever lights up by being the
	// thing tapped. Dimmed with the rest otherwise, or the boxes stay at full
	// strength around a graph that has stepped back and read as the subject.
	const lit = $derived(!focus?.dimming || focus.isActive(id));

	const { label, count, labelHeight, kind, tone, clickable } = $derived(data as GroupNodeData);
</script>

<!--
	The frame a set of resources sits in.

	A Node is drawn this way rather than as a box in the flow: a pod does not
	*depend on* its machine the way it depends on a secret, it is simply there.
	As a node it collected an edge from every pod and pulled the layout apart;
	as a frame it answers the same question by position — and a namespace spread
	over three machines becomes three frames you can see at a glance.

	The label sits in the band dagre already leaves empty above the first child,
	so naming the frame costs the layout nothing.
-->
<div
	class={[
		'h-full w-full rounded-lg border border-dashed bg-muted/20 transition-[opacity,background-color,border-color]',
		clickable ? 'border-border hover:border-ring hover:bg-muted/40' : 'border-border/60',
		!lit && 'opacity-40'
	]}
>
	<div
		class="absolute inset-x-0 top-[3px] flex items-center gap-1.5 px-2.5"
		style="height: {labelHeight}px"
	>
		{#if tone}
			<span class={['size-1.5 shrink-0 rounded-full', toneClass(tone).replace('text-', 'bg-')]}
			></span>
		{/if}
		{#if kind}
			<span
				class="shrink-0 text-[0.5625rem] leading-none tracking-wide text-muted-foreground/60 uppercase"
			>
				{kind}
			</span>
		{/if}
		<span class="truncate text-[0.625rem] leading-none font-medium text-muted-foreground">
			{label}
		</span>
		<span class="shrink-0 text-[0.625rem] leading-none text-muted-foreground/70 tabular-nums">
			{count}
		</span>
	</div>
</div>
