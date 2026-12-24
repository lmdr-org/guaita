<script lang="ts">
	import { toast } from 'svelte-sonner';
	import ScopePicker, { type ScopeItem } from '$lib/components/ScopePicker.svelte';
	import { getAppState } from '$lib/stores/context';

	const app = getAppState();

	let switching = $state(false);

	/**
	 * Only the contexts of the active cluster.
	 *
	 * Switching context inside a cluster is changing *who you are* there — a
	 * read-only user, a different default namespace — while switching cluster is
	 * changing where you are. Mixing both into one list makes the second look
	 * like the first.
	 */
	const items = $derived<ScopeItem[]>(
		app.contexts
			.filter((context) => context.cluster === app.cluster)
			.map((context) => ({
				value: context.name,
				label: context.name,
				hint: context.user
			}))
	);

	async function choose(name: string) {
		switching = true;
		try {
			await app.setContext(name);
		} catch (e) {
			toast.error('Cannot switch context', {
				description: e instanceof Error ? e.message : String(e)
			});
		} finally {
			switching = false;
		}
	}
</script>

<ScopePicker
	label="Context"
	prefix="as"
	current={app.context ?? 'No context'}
	{items}
	placeholder="Filter contexts…"
	empty="No context for this cluster."
	busy={switching}
	onselect={choose}
/>
