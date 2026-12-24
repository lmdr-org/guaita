<script lang="ts">
	import { page } from '$app/state';
	import type { KubeObject } from '$lib/kube/types';
	import { getTransport } from '$lib/transport';
	import Terminal from '$lib/components/Terminal.svelte';
	import * as Alert from '$lib/components/ui/alert';
	import { Skeleton } from '$lib/components/ui/skeleton';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';

	/**
	 * A shell on its own, for the separate window.
	 *
	 * It takes the pod by name rather than a resolved object because a popup is
	 * a fresh document: nothing crosses from the opener, so the address has to
	 * carry everything the session needs.
	 */

	const transport = getTransport();

	const namespace = $derived(page.url.searchParams.get('namespace') ?? '');
	const name = $derived(page.url.searchParams.get('pod') ?? '');
	const container = $derived(page.url.searchParams.get('container') ?? undefined);
	const shell = $derived(page.url.searchParams.get('shell') ?? '/bin/sh');

	let pod = $state<KubeObject | undefined>(undefined);
	let error = $state<string | undefined>(undefined);

	$effect(() => {
		const [ns, podName] = [namespace, name];
		if (!ns || !podName) {
			error = 'This address names no pod.';
			return;
		}

		let cancelled = false;
		transport
			.get({ group: '', version: 'v1', resource: 'pods' }, podName, ns)
			.then((result) => {
				if (!cancelled) pod = result.kind ? result : { ...result, kind: 'Pod' };
			})
			.catch((e: unknown) => {
				if (!cancelled) error = e instanceof Error ? e.message : String(e);
			});

		return () => {
			cancelled = true;
		};
	});
</script>

<svelte:head><title>{name || 'Shell'} — Guaita</title></svelte:head>

<div class="flex min-h-0 flex-1 flex-col">
	{#if error}
		<div class="p-3">
			<Alert.Root variant="destructive">
				<TriangleAlertIcon />
				<Alert.Title>Cannot open a shell</Alert.Title>
				<Alert.Description>{error}</Alert.Description>
			</Alert.Root>
		</div>
	{:else if !pod}
		<div class="p-3"><Skeleton class="h-64 w-full" /></div>
	{:else}
		<div class="shrink-0 px-3 pt-2">
			<p class="truncate text-xs text-muted-foreground">{name} · {namespace}</p>
		</div>
		<!-- Already a window of its own: offering to open another would loop. -->
		<Terminal {pod} {container} {shell} detachable={false} />
	{/if}
</div>
