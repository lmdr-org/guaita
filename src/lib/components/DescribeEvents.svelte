<script lang="ts">
	import { gvrOf } from '$lib/kube/discovery';
	import { age } from '$lib/kube/format';
	import type { KubeObject, ListResult } from '$lib/kube/types';
	import { getAppState } from '$lib/stores/context';
	import { getTransport } from '$lib/transport';
	import { Skeleton } from '$lib/components/ui/skeleton';
	import { cn } from '$lib/utils';

	type Props = { object: KubeObject };
	let { object }: Props = $props();

	const app = getAppState();
	const transport = getTransport();

	type Row = {
		key: string;
		type: string;
		reason: string;
		message: string;
		at: string;
		count: number;
	};

	let events = $state<Row[] | undefined>(undefined);
	let unavailable = $state(false);

	$effect(() => {
		const uid = object.metadata.uid;
		const namespace = object.metadata.namespace;
		const resource = app.discovery?.byKey['/v1/events'];
		if (!resource || !uid) return;

		let cancelled = false;
		events = undefined;
		unavailable = false;

		// `involvedObject.uid` is the precise selector: name alone would pull in
		// events of a deleted object that happened to share the name.
		transport
			.list(gvrOf(resource), {
				format: 'object',
				namespace,
				fieldSelector: `involvedObject.uid=${uid}`,
				limit: 100
			})
			.then((result) => {
				if (cancelled) return;
				events = (result as ListResult).items
					.map((e): Row => ({
						key: e.metadata.uid ?? e.metadata.name,
						type: e.type ?? 'Normal',
						reason: e.reason ?? '',
						message: e.message ?? '',
						at:
							e.series?.lastObservedTime ??
							e.lastTimestamp ??
							e.eventTime ??
							e.metadata.creationTimestamp ??
							'',
						count: e.count ?? e.series?.count ?? 1
					}))
					.sort((a, b) => Date.parse(b.at || '0') - Date.parse(a.at || '0'));
			})
			.catch(() => {
				if (!cancelled) unavailable = true;
			});

		return () => {
			cancelled = true;
		};
	});
</script>

<section
	class="pane flex flex-col gap-2 px-3 pt-4 pb-3"
	style="font-size: {app.fonts.events.size}px; font-family: {app.fonts.events.family};"
>
	<h3 class="pane-title">
		events{#if events?.length}<span class="font-normal text-muted-foreground">
				[{events.length}]
			</span>{/if}
	</h3>

	{#if unavailable}
		<p class="text-[1em] text-muted-foreground">Events could not be read.</p>
	{:else if events === undefined}
		<Skeleton class="h-12 w-full" />
	{:else if events.length === 0}
		<!-- kubectl says "<none>" here, and the distinction matters: no events is
		     not the same as events we failed to fetch. -->
		<p class="text-[1em] text-muted-foreground">No events recorded for this object.</p>
	{:else}
		<div class="-mx-3 -mb-3 divide-y divide-rule/60">
			{#each events as event (event.key)}
				<div class="flex flex-col gap-0.5 px-3 py-2">
					<div class="flex items-baseline justify-between gap-2">
						<span
							class={cn(
								'truncate text-[1em] font-medium',
								event.type === 'Warning' ? 'text-warning' : 'text-foreground'
							)}
						>
							{event.reason || event.type}
						</span>
						<span class="shrink-0 text-[0.92em] text-muted-foreground tabular-nums">
							{age(event.at)}{event.count > 1 ? ` ×${event.count}` : ''}
						</span>
					</div>
					<p class="text-[1em] text-muted-foreground">{event.message}</p>
				</div>
			{/each}
		</div>
	{/if}
</section>
