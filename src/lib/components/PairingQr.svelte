<script lang="ts">
	import { encode } from 'uqr';

	/** A QR code, as one path: crisp at any size, and nothing fetched. */
	let { text, label }: { text: string; label: string } = $props();

	/** Blank modules a reader needs around the code. */
	const QUIET = 3;

	const qr = $derived(encode(text, { ecc: 'M', border: 0 }));
	const side = $derived(qr.size + 2 * QUIET);
	const path = $derived(
		qr.data
			.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x + QUIET} ${y + QUIET}h1v1h-1z` : '')))
			.join('')
	);
</script>

<!-- Dark on white in both themes: a reversed code is one many readers refuse.
     Six whole pixels a module: a fraction makes some wider than others. -->
<svg
	viewBox="0 0 {side} {side}"
	role="img"
	aria-label={label}
	shape-rendering="crispEdges"
	style:width="{side * 6}px"
	class="max-w-full shrink-0 border border-rule bg-white text-black"
>
	<path d={path} fill="currentColor" />
</svg>
