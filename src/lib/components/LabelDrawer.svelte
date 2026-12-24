<script lang="ts">
	import { findResource, gvrOf } from '$lib/kube/discovery';
	import { healthOf } from '$lib/kube/health';
	import type { ApiResource, KubeObject, ListResult } from '$lib/kube/types';
	import { media } from '$lib/media.svelte';
	import { resourceDetailHref } from '$lib/routes';
	import { getAppState } from '$lib/stores/context';
	import { getTransport } from '$lib/transport';
	import * as Drawer from '$lib/components/ui/drawer';
	import HealthBadge from '$lib/components/HealthBadge.svelte';
	import { Badge } from '$lib/components/ui/badge';
	import { Spinner } from '$lib/components/ui/spinner';

	/**
	 * Everything wearing one label.
	 *
	 * A label is the only thing tying a Deployment to its Service to its
	 * ConfigMap, and following it by hand means retyping a selector into five
	 * different lists. Clicking it should just show them.
	 *
	 * A fixed set of kinds rather than everything discovery knows: a cluster
	 * exposes a hundred and fifty, most of which nobody labels, and a hundred
	 * and fifty list calls to find four objects is not a feature.
	 */

	type Props = { selector?: { key: string; value: string }; namespace?: string };
	let { selector = $bindable(), namespace }: Props = $props();

	const app = getAppState();
	const transport = getTransport();

	const KINDS: Array<[group: string, resource: string]> = [
		['', 'pods'],
		['apps', 'deployments'],
		['apps', 'statefulsets'],
		['apps', 'daemonsets'],
		['apps', 'replicasets'],
		['', 'services'],
		['', 'configmaps'],
		['', 'secrets'],
		['', 'persistentvolumeclaims'],
		['batch', 'jobs'],
		['batch', 'cronjobs'],
		['networking.k8s.io', 'ingresses']
	];

	type Hit = { resource: ApiResource; object: KubeObject };

	let hits = $state<Hit[] | undefined>(undefined);

	$effect(() => {
		const target = selector;
		const index = app.discovery;
		if (!target || !index) {
			hits = undefined;
			return;
		}

		let cancelled = false;
		hits = undefined;
		const labelSelector = `${target.key}=${target.value}`;

		Promise.allSettled(
			KINDS.map(async ([group, resource]) => {
				const api = findResource(index, group, resource);
				if (!api) return [];
				const list = (await transport.list(gvrOf(api), {
					format: 'object',
					namespace: api.namespaced ? namespace : undefined,
					labelSelector,
					limit: 50
				})) as ListResult;
				return list.items.map((object): Hit => ({ resource: api, object }));
			})
		).then((results) => {
			if (cancelled) return;
			hits = results
				.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
				.sort(
					(a, b) =>
						a.resource.kind.localeCompare(b.resource.kind) ||
						a.object.metadata.name.localeCompare(b.object.metadata.name)
				);
		});

		return () => {
			cancelled = true;
		};
	});

	const close = () => (selector = undefined);
</script>

<!--
	Bottom on a phone, right-hand side on a desktop: a sheet sliding up over a
	wide screen wastes the width it has, and one sliding in from the side of a
	phone has nowhere to go.
-->
<Drawer.Root
	open={!!selector}
	direction={media.desktop ? 'right' : 'bottom'}
	onOpenChange={(v) => !v && close()}
>
	<Drawer.Content class={media.desktop ? 'ml-auto h-full w-full max-w-md' : undefined}>
		<Drawer.Header class="pb-2">
			<Drawer.Title class="text-sm">Carrying this label</Drawer.Title>
			<Drawer.Description class="font-mono text-xs break-all">
				{selector?.key}={selector?.value}
				{namespace ? ` · ${namespace}` : ' · all namespaces'}
			</Drawer.Description>
		</Drawer.Header>

		<div class="min-h-0 flex-1 overflow-y-auto pb-6">
			{#if hits === undefined}
				<div class="flex items-center gap-2 px-4 py-6 text-xs text-muted-foreground">
					<Spinner /> Searching…
				</div>
			{:else if hits.length === 0}
				<p class="px-4 py-6 text-xs text-muted-foreground">
					Nothing else carries it — in the kinds worth checking.
				</p>
			{:else}
				<div class="divide-y">
					{#each hits as hit (`${hit.resource.resource}/${hit.object.metadata.namespace ?? ''}/${hit.object.metadata.name}`)}
						<a
							href={resourceDetailHref(
								gvrOf(hit.resource),
								hit.object.metadata.name,
								hit.resource.namespaced ? hit.object.metadata.namespace : undefined
							)}
							onclick={close}
							class="flex items-center gap-2 px-4 py-2 hover:bg-accent/50"
						>
							<div class="min-w-0 flex-1">
								<p class="truncate text-sm font-medium">{hit.object.metadata.name}</p>
								<p class="truncate text-xs text-muted-foreground">
									{hit.resource.kind}{hit.object.metadata.namespace
										? ` · ${hit.object.metadata.namespace}`
										: ''}
								</p>
							</div>
							<HealthBadge
								health={healthOf(
									hit.object.kind ? hit.object : { ...hit.object, kind: hit.resource.kind }
								)}
							/>
						</a>
					{/each}
				</div>
			{/if}
		</div>

		{#if hits?.length}
			<div class="border-t px-4 py-2">
				<Badge variant="secondary">{hits.length} objects</Badge>
			</div>
		{/if}
	</Drawer.Content>
</Drawer.Root>
