<script lang="ts">
	import * as Drawer from '$lib/components/ui/drawer';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Separator } from '$lib/components/ui/separator';
	import { age } from '$lib/kube/format';
	import { fluxManaged } from '$lib/kube/actions';
	import { findByKind, gvrOf } from '$lib/kube/discovery';
	import { toneClass } from '$lib/kube/health';
	import type { GraphNode } from '$lib/kube/graph';
	import { media } from '$lib/media.svelte';
	import { resourceDetailHref } from '$lib/routes';
	import { getAppState } from '$lib/stores/context';
	import ArrowRightIcon from '@lucide/svelte/icons/arrow-right';

	type Props = { node: GraphNode | undefined; onclose: () => void };
	let { node, onclose }: Props = $props();

	const app = getAppState();

	const open = $derived(!!node);

	/** The type that serves this kind, so the detail page can be addressed. */
	const resource = $derived(
		node && app.discovery ? findByKind(app.discovery, node.kind) : undefined
	);

	const href = $derived(
		node && resource ? resourceDetailHref(gvrOf(resource), node.name, node.namespace) : undefined
	);

	/**
	 * The handful of fields worth reading without leaving the graph.
	 *
	 * Per kind, and short on purpose: this is the condensed view, and anything
	 * that needs scrolling belongs on the detail page the button leads to.
	 */
	const facts = $derived.by<Array<[string, string]>>(() => {
		if (!node || node.missing) return [];
		const o = node.object;
		const out: Array<[string, string]> = [];

		if (o.metadata.namespace) out.push(['Namespace', o.metadata.namespace]);
		if (o.metadata.creationTimestamp) out.push(['Age', age(o.metadata.creationTimestamp)]);

		switch (node.kind) {
			case 'Pod':
				if (o.spec?.nodeName) out.push(['Node', o.spec.nodeName]);
				if (o.status?.podIP) out.push(['IP', o.status.podIP]);
				out.push(['Containers', String((o.spec?.containers ?? []).length)]);
				break;
			case 'Deployment':
			case 'StatefulSet':
			case 'ReplicaSet':
				out.push(['Replicas', `${o.status?.readyReplicas ?? 0}/${o.spec?.replicas ?? 0}`]);
				break;
			case 'Service':
				if (o.spec?.type) out.push(['Type', o.spec.type]);
				if (o.spec?.clusterIP) out.push(['ClusterIP', o.spec.clusterIP]);
				break;
			case 'Ingress': {
				const hosts = (o.spec?.rules ?? [])
					.map((r: { host?: string }) => r.host)
					.filter(Boolean) as string[];
				if (hosts.length) out.push(['Hosts', hosts.join(', ')]);
				break;
			}
			case 'PersistentVolumeClaim':
				if (o.spec?.resources?.requests?.storage) {
					out.push(['Size', o.spec.resources.requests.storage]);
				}
				if (o.spec?.storageClassName) out.push(['Class', o.spec.storageClassName]);
				break;
			case 'Secret':
			case 'ConfigMap':
				out.push(['Keys', String(Object.keys(o.data ?? {}).length)]);
				break;
			case 'Kustomization':
				if (o.spec?.path) out.push(['Path', o.spec.path]);
				if (o.status?.lastAppliedRevision) out.push(['Applied', o.status.lastAppliedRevision]);
				break;
			case 'HelmRelease': {
				const chart = o.spec?.chart?.spec;
				if (chart?.chart)
					out.push(['Chart', [chart.chart, chart.version].filter(Boolean).join(' ')]);
				break;
			}
			case 'GitRepository':
			case 'OCIRepository':
			case 'HelmRepository':
				if (o.spec?.url) out.push(['URL', o.spec.url]);
				if (o.status?.artifact?.revision) out.push(['Revision', o.status.artifact.revision]);
				break;
			case 'Certificate':
				if (o.spec?.dnsNames?.length) out.push(['Names', o.spec.dnsNames.join(', ')]);
				if (o.status?.notAfter) out.push(['Expires', String(o.status.notAfter).slice(0, 10)]);
				break;
			case 'Node':
				if (o.status?.nodeInfo?.kubeletVersion) {
					out.push(['Kubelet', o.status.nodeInfo.kubeletVersion]);
				}
				break;
		}

		const managed = fluxManaged(o);
		if (managed) out.push(['Flux', managed]);

		return out;
	});
</script>

<!--
	Non-modal and without a backdrop, deliberately.

	This drawer annotates the graph rather than replacing it: the point of
	tapping a node is to read it *while still seeing* where it sits and what it
	is connected to. A dimmed, blurred background would hide exactly the thing
	the panel is explaining, and a modal would make the graph unpannable.

	Bottom on a phone, where the thumb is; right on a desktop, where the canvas
	is wide and vertical space is what is scarce.
-->
<Drawer.Root
	{open}
	modal={false}
	shouldScaleBackground={false}
	direction={media.desktop ? 'right' : 'bottom'}
	onOpenChange={(next) => {
		if (!next) onclose();
	}}
>
	<Drawer.Content
		overlay={false}
		class={media.desktop ? '' : 'data-[vaul-drawer-direction=bottom]:max-h-[55vh]'}
	>
		{#if node}
			<Drawer.Header class="gap-1 pb-2">
				<div class="flex items-center gap-2">
					<span
						class={[
							'size-2 shrink-0 rounded-full',
							node.missing ? 'bg-destructive' : toneClass(node.health.tone).replace('text-', 'bg-')
						]}
					></span>
					<Drawer.Title class="truncate text-base">{node.name}</Drawer.Title>
				</div>
				<Drawer.Description class="flex items-center gap-2">
					<Badge variant="secondary">{node.kind}</Badge>
					{#if node.missing}
						<span class="text-destructive">Referenced by something, absent from the cluster.</span>
					{:else if node.health.label}
						<span class={toneClass(node.health.tone)}>{node.health.label}</span>
					{/if}
				</Drawer.Description>
			</Drawer.Header>

			<div class="min-h-0 flex-1 overflow-y-auto px-4 pb-2">
				{#if node.health.detail}
					<p class="pb-3 text-xs text-muted-foreground">{node.health.detail}</p>
				{/if}

				{#if facts.length}
					<dl class="flex flex-col gap-1.5">
						{#each facts as [key, value] (key)}
							<div class="flex items-baseline justify-between gap-3 text-xs">
								<dt class="shrink-0 text-muted-foreground">{key}</dt>
								<dd class="truncate text-right font-mono">{value}</dd>
							</div>
						{/each}
					</dl>
				{/if}

				{#if node.missing}
					<p class="text-xs text-muted-foreground">
						Nothing to open: this node stands for a name another object refers to. Either it was
						deleted, or the reference is a typo.
					</p>
				{/if}
			</div>

			{#if href}
				<Separator />
				<Drawer.Footer class="pt-3">
					<Button {href} size="sm" onclick={onclose}>
						Open detail
						<ArrowRightIcon data-icon="inline-end" />
					</Button>
				</Drawer.Footer>
			{/if}
		{/if}
	</Drawer.Content>
</Drawer.Root>
