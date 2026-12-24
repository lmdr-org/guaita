<script lang="ts">
	import { toast } from 'svelte-sonner';
	import ScopePicker, { type ScopeItem } from '$lib/components/ScopePicker.svelte';
	import { getAppState } from '$lib/stores/context';

	const app = getAppState();

	let switching = $state(false);

	/**
	 * The apiserver address as the second line.
	 *
	 * It is what actually distinguishes two clusters whose context names both
	 * read "admin@something", and on a phone it answers the most frequent
	 * failure before it happens: a private address only replies from inside the
	 * network that owns it.
	 */
	const items = $derived<ScopeItem[]>(
		app.clusters.map(({ name, contexts }) => ({
			value: name,
			label: name,
			hint: contexts[0]?.server
		}))
	);

	async function choose(cluster: string) {
		switching = true;
		try {
			await app.setCluster(cluster);
		} catch (e) {
			toast.error('Cannot switch cluster', {
				description: e instanceof Error ? e.message : String(e)
			});
		} finally {
			switching = false;
		}
	}
</script>

<ScopePicker
	label="Cluster"
	prefix="ctx"
	current={app.cluster ?? 'No cluster'}
	{items}
	placeholder="Filter clusters…"
	empty="No cluster in the kubeconfig."
	busy={switching}
	onselect={choose}
/>
