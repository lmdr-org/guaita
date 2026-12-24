<script lang="ts">
	import { gvrOf } from '$lib/kube/discovery';
	import type { KubeObject, ListResult } from '$lib/kube/types';
	import { resourceDetailHref } from '$lib/routes';
	import { getAppState } from '$lib/stores/context';
	import { getTransport } from '$lib/transport';
	import Terminal from '$lib/components/Terminal.svelte';
	import * as Alert from '$lib/components/ui/alert';
	import * as Empty from '$lib/components/ui/empty';
	import { Button } from '$lib/components/ui/button';
	import { Skeleton } from '$lib/components/ui/skeleton';
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';
	import WrenchIcon from '@lucide/svelte/icons/wrench';

	/**
	 * A shell in the toolbox, one tap away.
	 *
	 * The toolbox is an ordinary pod — reaching it meant walking to its
	 * namespace, finding a name with a hash in it, opening the detail and picking
	 * a tab. Four steps for the thing one reaches for most often when something
	 * is wrong. Fullscreen and the separate window belong to the terminal itself,
	 * so they work here and on any pod's Shell tab alike.
	 */

	const app = getAppState();
	const transport = getTransport();

	const config = $derived(app.toolbox ?? null);

	let pod = $state<KubeObject | undefined>(undefined);
	let error = $state<string | undefined>(undefined);
	let loading = $state(false);
	let reloadToken = $state(0);

	$effect(() => {
		const toolbox = config;
		void reloadToken;

		if (!toolbox) {
			pod = undefined;
			return;
		}

		const resource = app.discovery?.byKey['/v1/pods'];
		if (!resource) return;

		let cancelled = false;
		loading = true;
		error = undefined;

		transport
			.list(gvrOf(resource), {
				format: 'object',
				namespace: toolbox.namespace,
				labelSelector: toolbox.selector,
				limit: 10
			})
			.then((result) => {
				if (cancelled) return;
				// Newest running pod: a rollout leaves the old one Terminating for a
				// while, and landing in a pod that is about to die is worse than
				// waiting a second.
				const running = (result as ListResult).items
					.filter((p) => p.status?.phase === 'Running' && !p.metadata.deletionTimestamp)
					.sort((a, b) =>
						(b.metadata.creationTimestamp ?? '').localeCompare(a.metadata.creationTimestamp ?? '')
					);
				pod = running[0];
				if (!pod) error = `No running pod matches ${toolbox.selector} in ${toolbox.namespace}.`;
			})
			.catch((e: unknown) => {
				if (!cancelled) error = e instanceof Error ? e.message : String(e);
			})
			.finally(() => {
				if (!cancelled) loading = false;
			});

		return () => {
			cancelled = true;
		};
	});
</script>

<svelte:head><title>Toolbox — Guaita</title></svelte:head>

<div class="flex min-h-0 flex-1 flex-col">
	<div class="flex shrink-0 items-start gap-2 p-3">
		<div class="min-w-0 flex-1">
			<h1 class="truncate text-xl leading-tight font-bold text-primary">toolbox</h1>
			<p class="truncate text-xs text-muted-foreground">
				{#if pod}
					{pod.metadata.name} · {pod.metadata.namespace}
				{:else if config}
					{config.selector} · {config.namespace}
				{:else}
					Not configured
				{/if}
			</p>
		</div>
		{#if pod}
			<Button
				variant="ghost"
				size="icon"
				aria-label="Open the pod"
				href={resourceDetailHref(
					{ group: '', version: 'v1', resource: 'pods' },
					pod.metadata.name,
					pod.metadata.namespace
				)}
			>
				<ExternalLinkIcon />
			</Button>
		{/if}
		<Button
			variant="ghost"
			size="icon"
			aria-label="Reload"
			disabled={loading}
			onclick={() => reloadToken++}
		>
			<RefreshCwIcon class={loading ? 'animate-spin' : undefined} />
		</Button>
	</div>

	{#if !config}
		<Empty.Root>
			<Empty.Header>
				<Empty.Media variant="icon"><WrenchIcon /></Empty.Media>
				<Empty.Title>No toolbox configured</Empty.Title>
				<Empty.Description>
					Set <span class="font-mono">TOOLBOX_SELECTOR</span> on the server, and enable the terminal.
				</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else if error}
		<div class="px-3">
			<Alert.Root variant="destructive">
				<TriangleAlertIcon />
				<Alert.Title>Cannot reach the toolbox</Alert.Title>
				<Alert.Description>{error}</Alert.Description>
			</Alert.Root>
		</div>
	{:else if !pod}
		<div class="px-3"><Skeleton class="h-64 w-full" /></div>
	{:else}
		{#key pod.metadata.name}
			<Terminal {pod} container={config.container} shell={config.shell} />
		{/key}
	{/if}
</div>
