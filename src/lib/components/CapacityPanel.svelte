<script lang="ts">
	import { bytes, millicores } from '$lib/kube/format';
	import { resourceDetailHref } from '$lib/routes';
	import { getAppState } from '$lib/stores/context';
	import type { ClusterCapacity, NodeCapacity } from '$lib/stores/overview.svelte';
	import { PodMetrics } from '$lib/stores/podMetrics.svelte';
	import Meter from '$lib/components/Meter.svelte';
	import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
	import InfoIcon from '@lucide/svelte/icons/info';

	type Props = { capacity: ClusterCapacity; class?: string };
	let { capacity, class: className }: Props = $props();

	const app = getAppState();

	const cores = (n: number) => (n >= 10 ? Math.round(n).toString() : n.toFixed(1));
	const pct = (r: number) => `${Math.round(r * 100)}%`;
	const ratio = (value: number, total: number) => (total > 0 ? value / total : 0);

	/**
	 * Usage when metrics-server is there, requests otherwise — and the caption
	 * says which. Presenting requests as usage is the mistake that makes a
	 * capacity panel actively misleading: a cluster can be 100% requested and
	 * 5% busy.
	 */
	const basis = $derived(capacity.metricsAvailable ? 'used' : 'requested');
	const cpuValue = $derived(capacity.cpu.used ?? capacity.cpu.requested);
	const memValue = $derived(capacity.memory.used ?? capacity.memory.requested);

	const readyNodes = $derived(capacity.nodes.filter((n) => n.ready).length);

	/**
	 * One row open at a time. Opening CPU or memory traces the load to what is
	 * consuming it — a gauge at 90% is only half an answer until it names the
	 * pods — and opening nodes shows the per-node split. Collapsed by default:
	 * on a phone the breakdown pushes the failures off the screen.
	 */
	type Row = 'cpu' | 'memory' | 'nodes';
	let open = $state<Row | undefined>(undefined);
	const toggle = (row: Row) => (open = open === row ? undefined : row);

	// Pod usage is only fetched while someone is looking at it.
	const metrics = new PodMetrics(app);
	const tracing = $derived(
		capacity.metricsAvailable && (open === 'cpu' || open === 'memory') ? open : undefined
	);

	$effect(() => {
		if (!tracing) return;
		void app.epoch;
		metrics.start(app.namespace || undefined);
		return () => metrics.stop();
	});

	const consumers = $derived.by(() => {
		if (!tracing) return [];
		return [...metrics.rows.entries()]
			.map(([key, row]) => {
				const [namespace, name] = key.split('/');
				return { namespace, name, value: row.usage[tracing] ?? 0 };
			})
			.sort((a, b) => b.value - a.value)
			.slice(0, 5);
	});

	const PODS = { group: '', version: 'v1', resource: 'pods' };

	/** Same basis as the totals: usage when measured, requests otherwise. */
	function nodeLoad(node: NodeCapacity, key: 'cpu' | 'memory') {
		const m = node[key];
		const value = m.used ?? m.requested;
		const detail =
			key === 'cpu'
				? `${cores(value)}/${cores(m.allocatable)} cores`
				: `${bytes(value)}/${bytes(m.allocatable)}`;
		return { detail, ratio: ratio(value, m.allocatable) };
	}
</script>

{#snippet head(row: Row, label: string, figure: string, detail: string)}
	<button
		type="button"
		onclick={() => toggle(row)}
		aria-expanded={open === row}
		class="flex w-full items-baseline gap-2 text-left"
	>
		<ChevronRightIcon
			class={[
				'size-3.5 shrink-0 translate-y-0.5 text-muted-foreground transition-transform',
				open === row && 'rotate-90 text-primary'
			]}
		/>
		<span class="w-12 shrink-0 text-sm font-semibold">{label}</span>
		<span class="min-w-0 flex-1 truncate text-xs text-muted-foreground">{detail}</span>
		<span class="shrink-0 text-sm font-semibold">{figure}</span>
	</button>
{/snippet}

<section class={['pane flex flex-col gap-4 px-3 pt-5 pb-3.5', className]} aria-label="Capacity">
	<h2 class="pane-title">
		capacity
		<span class="font-normal text-muted-foreground">
			{readyNodes}/{capacity.nodes.length}
			{capacity.nodes.length === 1 ? 'node' : 'nodes'} ready
		</span>
	</h2>

	{#if !capacity.metricsAvailable}
		<p class="flex items-start gap-1.5 text-xs text-muted-foreground">
			<InfoIcon class="mt-px size-3.5 shrink-0" />
			Requests against allocatable: metrics-server is not installed, so real usage is unknown.
		</p>
	{/if}

	<div class="flex flex-col gap-1.5">
		{@render head(
			'cpu',
			'cpu',
			pct(ratio(cpuValue, capacity.cpu.allocatable)),
			`${cores(cpuValue)}/${cores(capacity.cpu.allocatable)} cores ${basis}`
		)}
		<Meter
			bare
			label="CPU"
			value={pct(ratio(cpuValue, capacity.cpu.allocatable))}
			ratio={ratio(cpuValue, capacity.cpu.allocatable)}
			secondaryRatio={capacity.metricsAvailable
				? ratio(capacity.cpu.requested, capacity.cpu.allocatable)
				: undefined}
			secondaryLabel="{cores(capacity.cpu.requested)} cores requested"
		/>
		{#if open === 'cpu'}{@render trace((n) => millicores(n))}{/if}
	</div>

	<div class="flex flex-col gap-1.5">
		{@render head(
			'memory',
			'mem',
			pct(ratio(memValue, capacity.memory.allocatable)),
			`${bytes(memValue)}/${bytes(capacity.memory.allocatable)} ${basis}`
		)}
		<Meter
			bare
			label="Memory"
			value={pct(ratio(memValue, capacity.memory.allocatable))}
			ratio={ratio(memValue, capacity.memory.allocatable)}
			secondaryRatio={capacity.metricsAvailable
				? ratio(capacity.memory.requested, capacity.memory.allocatable)
				: undefined}
			secondaryLabel="{bytes(capacity.memory.requested)} requested"
		/>
		{#if open === 'memory'}{@render trace((n) => bytes(n))}{/if}
	</div>

	<div class="flex flex-col gap-1.5">
		{#if capacity.diskAvailable}
			<div class="flex items-baseline gap-2 pl-5.5">
				<span class="w-12 shrink-0 text-sm font-semibold">disk</span>
				<span class="min-w-0 flex-1 truncate text-xs text-muted-foreground">
					{bytes(capacity.disk.used ?? 0)}/{bytes(capacity.disk.capacity)} used
				</span>
				<span class="shrink-0 text-sm font-semibold">
					{pct(ratio(capacity.disk.used ?? 0, capacity.disk.capacity))}
				</span>
			</div>
			<Meter
				bare
				label="Disk"
				value={pct(ratio(capacity.disk.used ?? 0, capacity.disk.capacity))}
				ratio={ratio(capacity.disk.used ?? 0, capacity.disk.capacity)}
			/>
		{:else}
			<!-- Usage comes from each kubelet's stats summary, behind the
			     privileged `nodes/proxy` subresource. Without it the nodes still
			     declare their capacity, and saying so beats an empty meter that
			     looks like zero usage. -->
			<div class="flex items-baseline gap-2 pl-5.5">
				<span class="w-12 shrink-0 text-sm font-semibold">disk</span>
				<span class="min-w-0 flex-1 truncate text-xs text-muted-foreground">capacity only</span>
				<span class="shrink-0 text-sm font-semibold">{bytes(capacity.disk.capacity)}</span>
			</div>
		{/if}
	</div>

	<!-- Volumes have no cluster-wide denominator: a storage class can be
	     thin-provisioned or backed by a disk nobody exported. So this is a
	     figure, not a meter — claiming a percentage would be inventing the
	     total. -->
	<div class="flex items-baseline gap-2 pl-5.5">
		<span class="w-12 shrink-0 text-sm font-semibold">pvc</span>
		<span class="min-w-0 flex-1 truncate text-xs text-muted-foreground">
			{capacity.storage.claims - capacity.storage.pending}/{capacity.storage.claims} bound
			{#if capacity.storage.pending > 0}
				· <span class="text-warning">{capacity.storage.pending} pending</span>
			{/if}
		</span>
		<span class="shrink-0 text-sm font-semibold">{bytes(capacity.storage.bound)}</span>
	</div>

	<div class="flex flex-col gap-3 border-t border-dashed border-rule pt-3">
		{@render head(
			'nodes',
			'nodes',
			`${capacity.pods.running}`,
			`${capacity.nodes.length} ${capacity.nodes.length === 1 ? 'node' : 'nodes'} · pods running`
		)}

		{#if open === 'nodes'}
			<div class="flex flex-col gap-3 pl-5.5">
				{#each capacity.nodes as node (node.name)}
					<div class="flex flex-col gap-1.5">
						<div class="flex items-baseline justify-between gap-2">
							<span class={['truncate text-sm font-medium', !node.ready && 'text-destructive']}>
								{node.name}
							</span>
							<span class="shrink-0 text-[0.6875rem] text-muted-foreground">
								{[
									...(node.ready ? [] : ['NotReady']),
									node.roles.join(',') || 'worker',
									`${node.pods.running}/${node.pods.allocatable} pods`
								].join(' · ')}
							</span>
						</div>
						<div class="grid gap-x-4 gap-y-1.5 sm:grid-cols-3">
							{#each [['cpu', 'cpu'], ['memory', 'mem']] as const as [key, label] (key)}
								{@const load = nodeLoad(node, key)}
								<Meter
									cells={16}
									label="{label} {load.detail} {basis}"
									value={pct(load.ratio)}
									ratio={load.ratio}
								/>
							{/each}
							{#if node.disk.used !== undefined}
								<Meter
									cells={16}
									label="disk {bytes(node.disk.used)}/{bytes(node.disk.capacity)} used"
									value={pct(ratio(node.disk.used, node.disk.capacity))}
									ratio={ratio(node.disk.used, node.disk.capacity)}
								/>
							{/if}
						</div>
					</div>
				{/each}
			</div>
		{/if}
	</div>
</section>

{#snippet trace(format: (n: number) => string)}
	<div class="mt-1.5 flex flex-col pl-5.5">
		{#if !capacity.metricsAvailable}
			<p class="text-xs text-muted-foreground">Needs metrics-server to name the consumers.</p>
		{:else if !consumers.length}
			<p class="text-xs text-muted-foreground">
				Reading pod usage<span class="blink text-primary">_</span>
			</p>
		{:else}
			<p class="pb-1 text-[0.6875rem] text-muted-foreground">top consumers</p>
			{#each consumers as pod (pod.namespace + '/' + pod.name)}
				<a
					href={resourceDetailHref(PODS, pod.name, pod.namespace)}
					class="flex items-baseline gap-2 py-1 text-xs hover:text-primary active:bg-muted"
				>
					<span class="min-w-0 flex-1 truncate">{pod.name}</span>
					<span class="hidden shrink-0 text-muted-foreground sm:inline">{pod.namespace}</span>
					<span class="w-14 shrink-0 text-right font-semibold">{format(pod.value)}</span>
				</a>
			{/each}
		{/if}
	</div>
{/snippet}
