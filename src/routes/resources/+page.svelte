<script lang="ts">
	import { gvrOf } from '$lib/kube/discovery';
	import { gvrKey } from '$lib/kube/path';
	import type { ApiResource } from '$lib/kube/types';
	import { resourceListHref } from '$lib/routes';
	import { getAppState } from '$lib/stores/context';
	import { Skeleton } from '$lib/components/ui/skeleton';
	import StarIcon from '@lucide/svelte/icons/star';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';
	import XIcon from '@lucide/svelte/icons/x';

	const app = getAppState();
	let filter = $state('');

	const pinned = $derived(
		app.favourites.map((k) => app.discovery?.byKey[k]).filter((r): r is ApiResource => !!r)
	);

	/**
	 * Groups by API group. It is the only taxonomy Kubernetes provides, and it
	 * naturally puts the CRDs of one operator together — Flux with Flux,
	 * cert-manager with cert-manager.
	 */
	const groups = $derived.by(() => {
		const q = filter.trim().toLowerCase();
		const matches = (r: ApiResource) =>
			!q ||
			r.kind.toLowerCase().includes(q) ||
			r.resource.includes(q) ||
			r.group.includes(q) ||
			!!r.shortNames?.some((s) => s.includes(q));

		const buckets = new Map<string, ApiResource[]>();
		for (const resource of app.discovery?.all ?? []) {
			if (!matches(resource)) continue;
			const name = resource.group || 'core';
			const bucket = buckets.get(name);
			if (bucket) bucket.push(resource);
			else buckets.set(name, [resource]);
		}

		return [...buckets.entries()]
			.map(([group, resources]) => ({ group, resources }))
			.sort((a, b) => {
				// `core` and `apps` first: those are the ones people open.
				const rank = (g: string) => (g === 'core' ? 0 : g === 'apps' ? 1 : 2);
				return rank(a.group) - rank(b.group) || a.group.localeCompare(b.group);
			});
	});

	/** What you would type at the prompt: the shortest alias, else the plural. */
	const alias = (r: ApiResource) =>
		r.shortNames?.length ? [...r.shortNames].sort((a, b) => a.length - b.length)[0] : r.resource;
</script>

<svelte:head><title>Kinds — Guaita</title></svelte:head>

<!-- Scrolling on the outside, stacking on the inside: as direct flex children
     of a bounded box the panes would shrink to fit instead of keeping their
     own height. -->
<div class="min-h-0 flex-1 overflow-y-auto">
	<div class="mx-auto flex w-full max-w-6xl flex-col gap-6 px-3 pt-3 pb-6 md:px-6 md:pt-5">
		<div class="flex flex-col gap-2">
			<h1 class="text-xl font-bold">
				<span class="text-primary">kinds</span><span
					class="text-base font-normal text-muted-foreground"
				>
					[{app.discovery?.all.length ?? '…'}]
				</span>
			</h1>
			<label
				class="flex h-10 items-center gap-2 rounded-[2px] border border-rule px-2.5 focus-within:border-primary md:max-w-md"
			>
				<span aria-hidden="true" class="font-bold text-primary">/</span>
				<input
					bind:value={filter}
					placeholder="kind, alias or group"
					aria-label="Filter kinds"
					autocapitalize="off"
					autocorrect="off"
					spellcheck="false"
					class="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
				/>
				{#if filter}
					<button
						type="button"
						aria-label="Clear the filter"
						onclick={() => (filter = '')}
						class="-mr-1 flex size-8 items-center justify-center text-muted-foreground"
					>
						<XIcon class="size-4" />
					</button>
				{/if}
			</label>
		</div>

		{#if app.discoveryError}
			<div role="alert" class="flex items-start gap-2 border border-destructive/60 p-3 text-sm">
				<TriangleAlertIcon class="mt-0.5 size-4 shrink-0 text-destructive" />
				<div class="min-w-0">
					<p class="font-semibold text-destructive">Discovery failed</p>
					<p class="text-xs break-words text-muted-foreground">{app.discoveryError}</p>
				</div>
			</div>
		{:else if !app.discovery}
			{#each { length: 3 }}
				<Skeleton class="h-28 w-full rounded-none" />
			{/each}
		{:else}
			{#if !groups.length}
				<p class="text-sm text-muted-foreground">
					No kind matches “{filter.trim()}”. The prompt (<span class="text-primary">:</span>) also
					finds namespaces and objects by name.
				</p>
			{/if}

			<div class="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-2">
				{#if pinned.length && !filter.trim()}
					{@render pane('pinned', pinned, true)}
				{/if}

				{#each groups as bucket (bucket.group)}
					{@render pane(bucket.group, bucket.resources, false)}
				{/each}
			</div>
		{/if}
	</div>
</div>

{#snippet pane(title: string, resources: ApiResource[], lead: boolean)}
	<section class="pane pt-3" aria-label={title}>
		<h2 class="pane-title">
			<span>{title}</span>
			<span class="font-normal text-muted-foreground">[{resources.length}]</span>
		</h2>
		<ul>
			{#each resources as resource (gvrKey(resource))}
				{@render row(resource)}
			{/each}
		</ul>
	</section>
{/snippet}

{#snippet row(resource: ApiResource)}
	{@const key = gvrKey(resource)}
	{@const starred = app.favourites.includes(key)}
	<li class="flex min-h-12 items-center">
		<a
			href={resourceListHref(gvrOf(resource))}
			class="flex min-w-0 flex-1 items-baseline gap-2 self-stretch py-3 pl-3 transition-colors hover:text-primary active:bg-primary active:text-primary-foreground"
		>
			<span class="min-w-0 truncate text-sm font-semibold">{resource.kind}</span>
			{#if !resource.namespaced}
				<span class="shrink-0 text-[0.6875rem] text-muted-foreground">cluster</span>
			{/if}
			<span class="ml-auto shrink-0 pr-1 text-xs text-muted-foreground">:{alias(resource)}</span>
		</a>
		<button
			type="button"
			aria-label={starred ? `Unpin ${resource.kind}` : `Pin ${resource.kind}`}
			aria-pressed={starred}
			onclick={() => app.toggleFavourite(key)}
			class={[
				'mr-1 flex size-10 shrink-0 items-center justify-center transition-colors',
				starred ? 'text-primary' : 'text-muted-foreground/60 hover:text-foreground'
			]}
		>
			<StarIcon class={['size-4', starred && 'fill-current']} strokeWidth={1.75} />
		</button>
	</li>
{/snippet}
