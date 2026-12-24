<script lang="ts">
	import ScopePicker, { type ScopeItem } from '$lib/components/ScopePicker.svelte';
	import { ALL_NAMESPACES } from '$lib/stores/app.svelte';
	import { getAppState } from '$lib/stores/context';

	const app = getAppState();

	const label = $derived(app.namespace === ALL_NAMESPACES ? 'all' : app.namespace);

	const items = $derived<ScopeItem[]>([
		{ value: ALL_NAMESPACES, label: 'all', hint: 'every namespace' },
		...app.namespaces.map((name) => ({ value: name, label: name }))
	]);
</script>

<!-- The last one to give way on a narrow screen: "all" cut to "a…" is unreadable,
     and what is in scope decides how to read everything below. -->
<ScopePicker
	class="max-w-[30vw] shrink-0"
	label="Namespace"
	prefix="ns"
	current={label}
	{items}
	placeholder="Filter namespaces…"
	empty="No namespaces."
	onselect={(value) => app.setNamespace(value)}
/>
