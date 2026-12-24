<script lang="ts">
	import { age, bytes, quantity } from '$lib/kube/format';
	import { getAppState } from '$lib/stores/context';
	import { getTransport } from '$lib/transport';
	import { findResource, gvrOf } from '$lib/kube/discovery';
	import { against, podLimits, podRequests } from '$lib/kube/resources';
	import { millicores } from '$lib/kube/format';
	import type { ListResult } from '$lib/kube/types';
	import { healthOf } from '$lib/kube/health';
	import type { KubeObject } from '$lib/kube/types';
	import DescribeEvents from '$lib/components/DescribeEvents.svelte';
	import ResourceBar from '$lib/components/ResourceBar.svelte';
	import SecretData from '$lib/components/SecretData.svelte';
	import LabelDrawer from '$lib/components/LabelDrawer.svelte';
	import { resourceDetailHref } from '$lib/routes';
	import { findByRef } from '$lib/kube/discovery';
	import { diagnose } from '$lib/kube/diagnose';
	import StethoscopeIcon from '@lucide/svelte/icons/stethoscope';
	import HealthBadge from '$lib/components/HealthBadge.svelte';
	import { Badge } from '$lib/components/ui/badge';
	import { Separator } from '$lib/components/ui/separator';
	import { cn } from '$lib/utils';

	type Props = { object: KubeObject };
	let { object }: Props = $props();

	const app = getAppState();

	const transport = getTransport();

	/**
	 * Live usage for this pod, per container.
	 *
	 * Fetched here rather than passed in: the detail view is opened one object
	 * at a time, and a single namespaced metrics call is cheaper than keeping a
	 * cluster-wide poll running behind every page.
	 */
	let usage = $state<Map<string, { cpu: number; memory: number }> | undefined>(undefined);

	$effect(() => {
		const isPod = object.kind === 'Pod';
		const resource = app.discovery && findResource(app.discovery, 'metrics.k8s.io', 'pods');
		if (!isPod || !resource) {
			usage = undefined;
			return;
		}

		let cancelled = false;
		transport
			.list(gvrOf(resource), {
				format: 'object',
				namespace: object.metadata.namespace,
				fieldSelector: `metadata.name=${object.metadata.name}`
			})
			.then((result) => {
				if (cancelled) return;
				const item = (result as ListResult).items[0];
				const containers = (item?.containers ?? []) as Array<{
					name: string;
					usage?: { cpu?: string; memory?: string };
				}>;
				usage = new Map(
					containers.map((c) => [
						c.name,
						{ cpu: quantity(c.usage?.cpu), memory: quantity(c.usage?.memory) }
					])
				);
			})
			.catch(() => {
				// No metrics-server, or RBAC says no. The requests and limits below
				// are still worth showing on their own.
				if (!cancelled) usage = undefined;
			});

		return () => {
			cancelled = true;
		};
	});

	const podTotals = $derived.by(() => {
		if (!usage) return undefined;
		const used = [...usage.values()].reduce(
			(acc, u) => ({ cpu: acc.cpu + u.cpu, memory: acc.memory + u.memory }),
			{ cpu: 0, memory: 0 }
		);
		return { used, requests: podRequests(object), limits: podLimits(object) };
	});

	const pct = (n: number | undefined) => (n === undefined ? '—' : `${n}%`);

	const health = $derived(healthOf(object));
	const diagnoses = $derived(diagnose(object));

	/** Opened by clicking a label; undefined keeps the drawer shut. */
	let labelSelector = $state<{ key: string; value: string } | undefined>(undefined);

	/**
	 * Volumes the pod mounts, with the claims made reachable.
	 *
	 * A PVC is the one volume with a life of its own — it can be Pending, lost,
	 * or stuck Terminating while the pod waits — so it is the one worth a link.
	 * ConfigMaps and Secrets get one too: a missing key there is a common cause
	 * of a container that will not start.
	 */
	const volumes = $derived.by(() => {
		type Volume = Record<string, { claimName?: string; name?: string; secretName?: string }>;
		const list = (object.spec?.volumes ?? []) as Array<{ name: string } & Volume>;

		// Where each volume is mounted, so the row says what it is *for*.
		const mounts = new Map<string, string[]>();
		for (const c of (object.spec?.containers ?? []) as Array<{
			volumeMounts?: Array<{ name: string; mountPath: string }>;
		}>) {
			for (const m of c.volumeMounts ?? []) {
				mounts.set(m.name, [...(mounts.get(m.name) ?? []), m.mountPath]);
			}
		}

		return list.map((v) => {
			const kind = Object.keys(v).find((k) => k !== 'name') ?? 'unknown';
			const body = v[kind] ?? {};
			const link =
				kind === 'persistentVolumeClaim' && body.claimName
					? { resource: 'persistentvolumeclaims', name: body.claimName }
					: kind === 'configMap' && body.name
						? { resource: 'configmaps', name: body.name }
						: kind === 'secret' && body.secretName
							? { resource: 'secrets', name: body.secretName }
							: undefined;

			return { name: v.name, kind, link, paths: mounts.get(v.name) ?? [] };
		});
	});

	/** Route to an owner, when discovery can name its resource. */
	function ownerHref(owner: { kind: string; name: string; apiVersion?: string }) {
		const index = app.discovery;
		if (!index) return undefined;
		const resource = findByRef(index, owner);
		if (!resource) return undefined;
		return resourceDetailHref(
			{ group: resource.group, version: resource.version, resource: resource.resource },
			owner.name,
			resource.namespaced ? object.metadata.namespace : undefined
		);
	}
	const labels = $derived(Object.entries(object.metadata.labels ?? {}));
	const owners = $derived(object.metadata.ownerReferences ?? []);

	/**
	 * Annotations are shown by key only, with the value behind a title.
	 * `kubectl.kubernetes.io/last-applied-configuration` alone is often a
	 * kilobyte of JSON, and printing it in full buries everything else — the
	 * same reason kubectl truncates it.
	 */
	const annotations = $derived(Object.entries(object.metadata.annotations ?? {}));

	const conditions = $derived(
		(object.status?.conditions ?? []) as Array<{
			type: string;
			status: string;
			reason?: string;
			message?: string;
			lastTransitionTime?: string;
		}>
	);

	type ContainerSpec = {
		name: string;
		image?: string;
		ports?: Array<{ containerPort?: number; name?: string; protocol?: string }>;
		resources?: { requests?: Record<string, string>; limits?: Record<string, string> };
		volumeMounts?: Array<{ name: string; mountPath: string; readOnly?: boolean }>;
	};
	type ContainerStatus = {
		name: string;
		ready?: boolean;
		restartCount?: number;
		image?: string;
		state?: Record<
			string,
			{ reason?: string; message?: string; exitCode?: number; startedAt?: string }
		>;
		lastState?: Record<string, { reason?: string; exitCode?: number; finishedAt?: string }>;
	};

	const containers = $derived.by(() => {
		const specs: ContainerSpec[] = [
			...((object.spec?.initContainers ?? []) as ContainerSpec[]),
			...((object.spec?.containers ?? []) as ContainerSpec[])
		];
		const statuses: ContainerStatus[] = [
			...((object.status?.initContainerStatuses ?? []) as ContainerStatus[]),
			...((object.status?.containerStatuses ?? []) as ContainerStatus[])
		];
		return specs.map((spec) => {
			const status = statuses.find((s) => s.name === spec.name);
			const stateName = status?.state ? Object.keys(status.state)[0] : undefined;
			const state = stateName ? status!.state![stateName] : undefined;
			return {
				spec,
				status,
				stateName,
				reason: state?.reason,
				message: state?.message,
				lastExit: status?.lastState?.terminated
			};
		});
	});

	/** `250m` -> `250m`, `2` -> `2`; memory through `bytes()`. */
	function resource(value: string | undefined, kind: 'cpu' | 'memory'): string | undefined {
		if (!value) return undefined;
		return kind === 'memory' ? bytes(quantity(value)) : value;
	}

	/** Fields worth naming for the kinds people actually describe. */
	const facts = $derived.by(() => {
		const out: Array<[string, string]> = [];
		const push = (k: string, v: unknown) => {
			if (v !== undefined && v !== null && v !== '') out.push([k, String(v)]);
		};

		push('Namespace', object.metadata.namespace);
		push(
			'Created',
			object.metadata.creationTimestamp && `${age(object.metadata.creationTimestamp)} ago`
		);

		switch (object.kind) {
			case 'Pod':
				push('Node', object.spec?.nodeName);
				push('Pod IP', object.status?.podIP);
				push('Service account', object.spec?.serviceAccountName);
				push('QoS class', object.status?.qosClass);
				push('Restart policy', object.spec?.restartPolicy);
				break;
			case 'Deployment':
			case 'StatefulSet':
			case 'ReplicaSet':
				push(
					'Replicas',
					`${object.status?.readyReplicas ?? 0} ready / ${object.spec?.replicas ?? 0} desired`
				);
				push('Strategy', object.spec?.strategy?.type ?? object.spec?.updateStrategy?.type);
				break;
			case 'Service':
				push('Type', object.spec?.type);
				push('Cluster IP', object.spec?.clusterIP);
				push(
					'Ports',
					(object.spec?.ports ?? [])
						.map((p: { port: number; protocol?: string }) => `${p.port}/${p.protocol ?? 'TCP'}`)
						.join(', ')
				);
				break;
			case 'Node':
				push('Kubelet', object.status?.nodeInfo?.kubeletVersion);
				push('OS image', object.status?.nodeInfo?.osImage);
				push('Schedulable', object.spec?.unschedulable ? 'no (cordoned)' : 'yes');
				break;
			case 'PersistentVolumeClaim':
				push('Storage class', object.spec?.storageClassName);
				push('Capacity', object.status?.capacity?.storage);
				push('Access modes', (object.spec?.accessModes ?? []).join(', '));
				break;
		}

		// Flux and most operators put the source and the applied revision here.
		push(
			'Source',
			object.spec?.sourceRef && `${object.spec.sourceRef.kind}/${object.spec.sourceRef.name}`
		);
		push('Path', object.spec?.path);
		push('Chart', object.spec?.chart?.spec?.chart);
		push('Interval', object.spec?.interval);
		push('Suspended', object.spec?.suspend === true ? 'yes' : undefined);
		push('Revision', object.status?.lastAppliedRevision ?? object.status?.lastAttemptedRevision);

		return out;
	});
</script>

<!-- The container carries the configured size; everything inside is in `em`
     so the hierarchy holds at any size. -->
<div
	class="flex flex-col gap-4"
	style="font-size: {app.fonts.describe.size}px; font-family: {app.fonts.describe.family};"
>
	<div class="flex flex-col gap-2">
		<HealthBadge {health} />
		{#if health.detail}
			<p class="text-[1em] text-muted-foreground">{health.detail}</p>
		{/if}
		{#if object.metadata.deletionTimestamp}
			<p class="text-[1em] text-warning">
				Deletion requested {age(object.metadata.deletionTimestamp)} ago
			</p>
		{/if}
	</div>

	{#if diagnoses.length}
		<!-- First, before the metadata: when something is broken this is what the
		     page was opened to find out. -->
		<div class="flex flex-col gap-2">
			{#each diagnoses as d (d.title)}
				<div
					class={[
						'flex flex-col gap-1.5 border p-2.5',
						d.tone === 'error'
							? 'border-destructive/40 bg-destructive/5'
							: 'border-warning/40 bg-warning/5'
					]}
				>
					<div class="flex items-start gap-2">
						<StethoscopeIcon
							class={[
								'mt-0.5 size-4 shrink-0',
								d.tone === 'error' ? 'text-destructive' : 'text-warning'
							]}
						/>
						<span class="text-[1.17em] font-medium">{d.title}</span>
					</div>
					{#if d.detail}
						<p class="text-[1em] text-muted-foreground">{d.detail}</p>
					{/if}
					<ul class="flex list-disc flex-col gap-0.5 pl-8 text-[1em]">
						{#each d.actions as action (action)}
							<li>{action}</li>
						{/each}
					</ul>
				</div>
			{/each}
		</div>
	{/if}

	<dl class="grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-3 gap-y-1 text-[1em]">
		{#each facts as [key, value] (key)}
			<dt class="truncate text-muted-foreground">{key}</dt>
			<dd class="min-w-0 break-words">{value}</dd>
		{/each}
	</dl>

	{#if containers.length}
		<section class="pane flex flex-col gap-2 px-3 pt-4 pb-3">
			<h3 class="pane-title">containers</h3>

			{#if podTotals && containers.length > 1}
				<!-- Only worth showing when it aggregates something. On a
				     single-container pod the total *is* the container, and printing
				     both said the same numbers twice. -->
				<div class="flex flex-col gap-2 border-b border-dashed border-rule pb-3">
					<span class="text-[0.92em] text-muted-foreground">Pod total</span>
					<ResourceBar
						label="CPU"
						used={millicores(podTotals.used.cpu)}
						usedValue={podTotals.used.cpu}
						request={podTotals.requests.cpu}
						limit={podTotals.limits.cpu}
						formatBudget={millicores}
					/>
					<ResourceBar
						label="Memory"
						used={bytes(podTotals.used.memory)}
						usedValue={podTotals.used.memory}
						request={podTotals.requests.memory}
						limit={podTotals.limits.memory}
						formatBudget={bytes}
					/>
				</div>
			{/if}
			{#each containers as c (c.spec.name)}
				<div
					class="flex flex-col gap-1 border-t border-dashed border-rule pt-2.5 first-of-type:border-t-0 first-of-type:pt-0"
				>
					<div class="flex items-baseline justify-between gap-2">
						<span class="truncate text-[1em] font-medium">{c.spec.name}</span>
						<span
							class={cn(
								'shrink-0 text-[0.92em]',
								c.stateName === 'running' ? 'text-muted-foreground' : 'text-warning'
							)}
						>
							{c.reason ?? c.stateName ?? 'unknown'}{c.status?.restartCount
								? ` · ${c.status.restartCount} restarts`
								: ''}
						</span>
					</div>
					<p class="text-[0.92em] break-all text-muted-foreground">
						{c.status?.image ?? c.spec.image}
					</p>
					{#if c.message}
						<p class="text-[0.92em] text-warning">{c.message}</p>
					{:else if c.lastExit}
						<p class="text-[0.92em] text-muted-foreground">
							last exit {c.lastExit.exitCode}{c.lastExit.reason ? ` (${c.lastExit.reason})` : ''}
							{c.lastExit.finishedAt ? `, ${age(c.lastExit.finishedAt)} ago` : ''}
						</p>
					{/if}
					{#if c.spec.ports?.length}
						<p class="text-[0.92em] text-muted-foreground">
							ports {c.spec.ports
								.map((p) => `${p.containerPort}/${p.protocol ?? 'TCP'}`)
								.join(', ')}
						</p>
					{/if}
					{#if usage?.get(c.spec.name)}
						{@const u = usage.get(c.spec.name)!}
						<div class="mt-1 flex flex-col gap-2">
							<ResourceBar
								label="CPU"
								used={millicores(u.cpu)}
								usedValue={u.cpu}
								request={quantity(c.spec.resources?.requests?.cpu)}
								limit={quantity(c.spec.resources?.limits?.cpu)}
								formatBudget={millicores}
							/>
							<ResourceBar
								label="Memory"
								used={bytes(u.memory)}
								usedValue={u.memory}
								request={quantity(c.spec.resources?.requests?.memory)}
								limit={quantity(c.spec.resources?.limits?.memory)}
								formatBudget={bytes}
							/>
						</div>
					{/if}
					{#if !usage?.get(c.spec.name) && (c.spec.resources?.requests || c.spec.resources?.limits)}
						<p class="text-[0.92em] text-muted-foreground">
							{[
								resource(c.spec.resources?.requests?.cpu, 'cpu') &&
									`req ${resource(c.spec.resources?.requests?.cpu, 'cpu')} cpu`,
								resource(c.spec.resources?.requests?.memory, 'memory') &&
									`req ${resource(c.spec.resources?.requests?.memory, 'memory')}`,
								resource(c.spec.resources?.limits?.cpu, 'cpu') &&
									`limit ${resource(c.spec.resources?.limits?.cpu, 'cpu')} cpu`,
								resource(c.spec.resources?.limits?.memory, 'memory') &&
									`limit ${resource(c.spec.resources?.limits?.memory, 'memory')}`
							]
								.filter(Boolean)
								.join(' · ')}
						</p>
					{/if}
				</div>
			{/each}
		</section>
	{/if}

	{#if object.kind === 'Secret'}
		<Separator />
		<SecretData {object} />
	{/if}

	{#if volumes.length}
		<section class="pane flex flex-col gap-2 px-3 pt-4 pb-3">
			<h3 class="pane-title">volumes</h3>
			<div class="-mx-3 -mb-3 divide-y divide-rule/60">
				{#each volumes as volume (volume.name)}
					<div class="flex items-center gap-2 px-3 py-2">
						<div class="min-w-0 flex-1">
							{#if volume.link}
								<a
									href={resourceDetailHref(
										{ group: '', version: 'v1', resource: volume.link.resource },
										volume.link.name,
										object.metadata.namespace
									)}
									class="truncate text-[1em] font-medium underline-offset-2 hover:underline"
								>
									{volume.link.name}
								</a>
							{:else}
								<span class="truncate text-[1em] font-medium">{volume.name}</span>
							{/if}
							<p class="truncate text-[0.92em] text-muted-foreground">
								{volume.kind}{volume.paths.length ? ` → ${volume.paths.join(', ')}` : ''}
							</p>
						</div>
					</div>
				{/each}
			</div>
		</section>
	{/if}

	{#if conditions.length}
		<section class="pane flex flex-col gap-2 px-3 pt-4 pb-3">
			<h3 class="pane-title">conditions</h3>
			<div class="-mx-3 -mb-3 divide-y divide-rule/60">
				{#each conditions as condition (condition.type)}
					<div class="flex flex-col gap-0.5 px-3 py-2">
						<div class="flex items-baseline justify-between gap-2">
							<span class="truncate text-[1em] font-medium">{condition.type}</span>
							<span class="shrink-0 text-[0.92em] text-muted-foreground tabular-nums">
								{condition.status}{condition.lastTransitionTime
									? ` · ${age(condition.lastTransitionTime)}`
									: ''}
							</span>
						</div>
						{#if condition.reason}
							<p class="text-[0.92em] text-muted-foreground">{condition.reason}</p>
						{/if}
						{#if condition.message}
							<p class="text-[1em] text-foreground/80">{condition.message}</p>
						{/if}
					</div>
				{/each}
			</div>
		</section>
	{/if}

	{#if owners.length}
		<section class="pane flex flex-col gap-1.5 px-3 pt-4 pb-3">
			<h3 class="pane-title">controlled by</h3>
			<div class="flex flex-wrap gap-1.5">
				{#each owners as owner (owner.uid)}
					{@const href = ownerHref(owner)}
					<!-- Not every owner resolves: a CRD removed since leaves a dangling
					     reference, and a link that goes nowhere is worse than a label. -->
					<svelte:element this={href ? 'a' : 'span'} {href}>
						<Badge variant="outline" class={href ? 'cursor-pointer hover:bg-accent' : undefined}>
							{owner.kind}/{owner.name}
						</Badge>
					</svelte:element>
				{/each}
			</div>
		</section>
	{/if}

	{#if labels.length}
		<section class="pane flex flex-col gap-1.5 px-3 pt-4 pb-3">
			<h3 class="pane-title">labels</h3>
			<div class="flex flex-wrap gap-1.5">
				{#each labels as [key, value] (key)}
					<button type="button" onclick={() => (labelSelector = { key, value })}>
						<Badge
							variant="secondary"
							class="max-w-full cursor-pointer font-mono text-[0.92em] hover:bg-accent"
						>
							<span class="truncate">{key}={value}</span>
						</Badge>
					</button>
				{/each}
			</div>
		</section>
	{/if}

	{#if annotations.length}
		<section class="pane flex flex-col gap-1.5 px-3 pt-4 pb-3">
			<h3 class="pane-title">annotations</h3>
			<div class="flex flex-wrap gap-1.5">
				{#each annotations as [key, value] (key)}
					<Badge variant="outline" class="max-w-full font-mono text-[0.92em]" title={value}>
						<span class="truncate">{key}</span>
					</Badge>
				{/each}
			</div>
		</section>
	{/if}

	<DescribeEvents {object} />
</div>

<LabelDrawer bind:selector={labelSelector} namespace={object.metadata.namespace} />
