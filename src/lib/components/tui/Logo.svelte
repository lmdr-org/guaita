<script lang="ts">
	/**
	 * The mark, drawn inline so it can take the theme's ink.
	 *
	 * An eye whose iris is the Kubernetes heptagon and whose pupil is a block
	 * cursor. The cursor blinks while the application is connected — the same
	 * signal a terminal gives when it is waiting on you — and holds still, in
	 * the failure ink, when it is not.
	 */
	type Props = { live?: boolean; lost?: boolean; class?: string };
	let { live = false, lost = false, class: className }: Props = $props();
</script>

<svg viewBox="30 96 452 320" aria-hidden="true" class={className}>
	<path
		d="M40 256 C 136 104, 376 104, 472 256 C 376 408, 136 408, 40 256 Z"
		fill="none"
		stroke="currentColor"
		stroke-width="30"
	/>
	<polygon
		points="256.0,176.0 318.5,206.1 334.0,273.8 290.7,328.1 221.3,328.1 178.0,273.8 193.5,206.1"
		fill="currentColor"
	/>
	<rect
		x="236"
		y="216"
		width="40"
		height="80"
		class={[lost ? 'fill-destructive' : 'fill-background', live && !lost && 'blink']}
	/>
</svg>
