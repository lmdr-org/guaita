<script lang="ts">
	import { dump } from 'js-yaml';
	import { getAppState } from '$lib/stores/context';
	import { toast } from 'svelte-sonner';
	import type { KubeObject } from '$lib/kube/types';
	import { Button } from '$lib/components/ui/button';
	import CopyIcon from '@lucide/svelte/icons/copy';
	import PencilIcon from '@lucide/svelte/icons/pencil';

	type Props = {
		object: KubeObject;
		/** Absent when there is nothing to edit into, or no right to. */
		onedit?: () => void;
	};
	let { object, onedit }: Props = $props();

	const app = getAppState();

	const yaml = $derived.by(() => {
		// `managedFields` is often half the document and is of no interest when
		// reading — kubectl hides it by default too.
		const { managedFields, ...metadata } = object.metadata as Record<string, unknown>;
		void managedFields;
		try {
			return dump({ ...object, metadata }, { lineWidth: 100, noRefs: true, sortKeys: false });
		} catch (e) {
			return `# Cannot serialise: ${e}`;
		}
	});

	async function copy() {
		try {
			await navigator.clipboard.writeText(yaml);
			toast.success('YAML copied');
		} catch {
			// The clipboard requires a secure context; over plain HTTP it does
			// not exist, and failing silently would let the user believe the
			// copy worked.
			toast.error('Clipboard unavailable');
		}
	}
</script>

<div class="relative">
	<div class="absolute top-2 right-2 z-10 flex gap-2">
		{#if onedit}
			<Button variant="outline" size="sm" onclick={onedit} aria-label="Edit the YAML">
				<PencilIcon data-icon="inline-start" />
				Edit
			</Button>
		{/if}
		<Button variant="outline" size="sm" onclick={copy} aria-label="Copy the YAML">
			<CopyIcon data-icon="inline-start" />
			Copy
		</Button>
	</div>

	<!-- Horizontal scrolling confined to the block: a 200-character line must
	     not drag the whole page sideways. -->
	<pre
		class="max-w-full overflow-x-auto rounded-md border bg-muted/40 p-3 leading-relaxed"
		style="font-size: {app.fonts.yaml.size}px; font-family: {app.fonts.yaml.family};">{yaml}</pre>
</div>
