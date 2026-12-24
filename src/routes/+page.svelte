<script lang="ts">
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { enterDemo } from '$lib/demo/mode';
	import { readingOf } from '$lib/kube/coverage';
	import { findByRef, gvrOf } from '$lib/kube/discovery';
	import { age } from '$lib/kube/format';
	import type { Tone } from '$lib/kube/health';
	import { resourceDetailHref } from '$lib/routes';
	import { getAppState } from '$lib/stores/context';
	import { Overview, type Finding, type WarningEvent } from '$lib/stores/overview.svelte';
	import { freshness, type Phase } from '$lib/stores/freshness.svelte';
	import CapacityPanel from '$lib/components/CapacityPanel.svelte';
	import { Skeleton } from '$lib/components/ui/skeleton';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';

	const app = getAppState();

	/**
	 * Route to the object an event is about, when discovery can name its
	 * resource. Cluster-scoped kinds land without a namespace segment.
	 */
	function eventHref(event: WarningEvent): string | undefined {
		const index = app.discovery;
		if (!index || !event.involved.name) return undefined;

		const resource = findByRef(index, event.involved);
		if (!resource) return undefined;

		return resourceDetailHref(
			gvrOf(resource),
			event.involved.name,
			resource.namespaced ? event.involved.namespace : undefined
		);
	}
	const overview = new Overview(app);

	// Re-probe when the namespace changes, and every thirty seconds while the
	// screen is visible. Nothing is probed in the background: the next wake-up
	// refreshes, and the timestamp says honestly how old the data is.
	$effect(() => {
		app.namespace;
		// And on a cluster switch: every finding on screen is about the cluster
		// we just left.
		void app.epoch;
		// Untracked: the sweep reads discovery, which arrives while it runs. As a
		// dependency, that started everything a second time on every opening.
		untrack(() => void overview.refresh());
	});

	$effect(() => {
		const timer = setInterval(() => {
			if (!document.hidden) void overview.refresh();
		}, 30_000);
		const onVisible = () => {
			if (!document.hidden) void overview.refresh();
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => {
			clearInterval(timer);
			document.removeEventListener('visibilitychange', onVisible);
			overview.stop();
		};
	});

	// Ticks the "updated … ago" line without re-probing: a timestamp that only
	// moves when the data does cannot tell you the data stopped moving.
	let now = $state(Date.now());
	$effect(() => {
		const timer = setInterval(() => (now = Date.now()), 5_000);
		return () => clearInterval(timer);
	});

	const updated = $derived(
		overview.lastLoadedAt ? age(new Date(overview.lastLoadedAt), now) : undefined
	);
	const errors = $derived(overview.findings.filter((f) => f.health.tone === 'error'));
	const warnings = $derived(overview.findings.filter((f) => f.health.tone === 'warn'));
	const moving = $derived(overview.findings.filter((f) => f.health.tone === 'progressing'));

	/**
	 * How much of the sweep was read. `unread` means no verdict at all: zero
	 * findings among zero objects read is not "all clear", it is "not looked".
	 */
	const reading = $derived(overview.coverage ? readingOf(overview.coverage) : undefined);
	/** Discovery itself failed, or every probe did: either way, no verdict. */
	const unreached = $derived(!!overview.error && !overview.lastLoadedAt);
	const unread = $derived(reading === 'unread' || unreached);
	/** Everything refused rather than broken: the fix is RBAC, not the network. */
	const allRefused = $derived(
		unread && !!overview.coverage?.refused.length && !overview.coverage.failed.length
	);
	const actingAs = $derived(app.session?.actingAs ?? undefined);

	/** Named for the status line: how far to trust what is on this screen. */
	const phase = $derived.by((): Phase | undefined => {
		if (overview.error || unread) return 'lost';
		if (!overview.lastLoadedAt) return undefined;
		return now - overview.lastLoadedAt > 90_000 ? 'stale' : 'live';
	});
	$effect(() => freshness.report(phase));

	const verdict = $derived(
		unread
			? 'Cluster not read: no verdict.'
			: !errors.length && !warnings.length
				? reading === 'complete'
					? 'All clear.'
					: 'Nothing failing in the kinds that could be read.'
				: `${errors.length} failing, ${warnings.length} to watch, ${moving.length} moving.`
	);
	const scope = $derived(app.namespace ? `in ${app.namespace}` : 'across the cluster');
	const firstProbe = $derived(!overview.lastLoadedAt && !unreached);

	/** Short form of a kind, as k9s prints it at its prompt. */
	function alias(finding: Finding): string {
		const r =
			app.discovery?.byKey[`${finding.gvr.group}/${finding.gvr.version}/${finding.gvr.resource}`];
		const short = r?.shortNames?.length
			? [...r.shortNames].sort((a, b) => a.length - b.length)[0]
			: undefined;
		return short ?? finding.kind.toLowerCase();
	}

	const CELL: Record<Tone, string> = {
		error: 'bg-destructive',
		warn: 'bg-warning',
		progressing: 'bg-progressing',
		ok: 'bg-success',
		unknown: 'bg-muted-foreground'
	};

	const INK: Record<Tone, string> = {
		error: 'text-destructive',
		warn: 'text-warning',
		progressing: 'text-progressing',
		ok: 'text-success',
		unknown: 'text-muted-foreground'
	};
</script>

<svelte:head><title>Cluster health — Guaita</title></svelte:head>

{#snippet counter(count: number | undefined, label: string, ink: string, href: string)}
	<!-- A zero is printed unlit, never hidden: it is the proof the check ran.
	     A `?` is printed unlit too, and means the opposite: nothing was read,
	     so there is no count to give. -->
	<svelte:element
		this={count ? 'a' : 'span'}
		href={count ? href : undefined}
		class={['flex items-baseline gap-2', count ? ink : 'ghost']}
	>
		<span class="text-[2.5rem] leading-none font-bold md:text-5xl">{count ?? '?'}</span>
		<span class="text-xs font-bold tracking-wider uppercase md:text-sm">{label}</span>
	</svelte:element>
{/snippet}

{#snippet findingPane(id: string, title: string, items: Finding[], tone: Tone)}
	{#if items.length}
		<section {id} class="pane scroll-mt-4 pt-3" aria-label={title}>
			<h2 class="pane-title">
				<span class={INK[tone]}>{title}</span>
				<span class="font-normal text-muted-foreground">[{items.length}]</span>
			</h2>
			<ul>
				{#each items as finding (finding.key)}
					<li>
						<a
							href={resourceDetailHref(finding.gvr, finding.name, finding.namespace)}
							class="flex flex-col gap-0.5 px-3 py-2.5 transition-colors hover:bg-muted active:bg-primary active:text-primary-foreground active:*:text-primary-foreground"
						>
							<div class="flex items-baseline gap-2">
								<span class={['size-2 shrink-0 self-center', CELL[tone]]} aria-hidden="true"></span>
								<span class={['min-w-0 flex-1 truncate text-sm font-semibold', INK[tone]]}>
									{finding.name}
								</span>
								<span class={['shrink-0 text-xs font-semibold', INK[tone]]}>
									{finding.health.label}
								</span>
							</div>
							<div class="flex items-baseline gap-2 pl-4 text-xs text-muted-foreground">
								<span class="shrink-0 text-foreground/70">{alias(finding)}</span>
								{#if finding.namespace}<span class="shrink-0">{finding.namespace}</span>{/if}
								<span class="min-w-0 flex-1 truncate">{finding.health.detail ?? ''}</span>
							</div>
						</a>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
{/snippet}

<!-- Scrolling on the outside, stacking on the inside: as direct flex children
     of a bounded box the panes would shrink to fit instead of keeping their
     own height. -->
<div class="min-h-0 flex-1 overflow-y-auto">
	<div class="mx-auto flex w-full max-w-6xl flex-col gap-6 px-3 pt-4 pb-6 md:px-6 md:pt-6">
		<header class="flex flex-col gap-3">
			<div class="flex items-center gap-2 text-xs text-muted-foreground">
				<span class="min-w-0 flex-1 truncate">
					{#if firstProbe}
						probing {scope}<span class="blink text-primary">_</span>
					{:else}
						{updated ? `${updated} ago` : 'no answer'} · {app.namespace || 'all namespaces'}<span
							class="hidden sm:inline"
						>
							{' · '}{#if reading === 'complete'}{overview.probed} kinds probed{:else if overview.coverage && !unread}{overview
									.coverage.read}/{overview.coverage.total} kinds read{/if}
						</span>
					{/if}
				</span>
				<button
					type="button"
					onclick={() => overview.refresh(true)}
					disabled={overview.loading}
					aria-label="Probe again"
					class="-my-2 flex h-9 items-center gap-1.5 px-2 text-muted-foreground transition-colors hover:text-primary disabled:opacity-60"
				>
					<RefreshCwIcon class={['size-3.5', overview.loading && 'animate-spin']} />
					<span>refresh</span>
				</button>
			</div>

			<!-- The verdict: one line of three counters at display size, the way a
			     TUI prints its header. The sentence is for screen readers. -->
			<h1 aria-label={firstProbe ? 'Reading the cluster' : verdict}>
				{#if firstProbe}
					<span class="text-[2.5rem] leading-none font-bold text-muted-foreground md:text-5xl">
						…
					</span>
				{:else}
					<span class="flex flex-wrap items-baseline gap-x-6 gap-y-2" aria-hidden="true">
						{@render counter(
							unread ? undefined : errors.length,
							'failing',
							'text-destructive',
							'#failing'
						)}
						{@render counter(
							unread ? undefined : warnings.length,
							'watch',
							'text-warning',
							'#watch'
						)}
						{@render counter(
							unread ? undefined : moving.length,
							'moving',
							'text-progressing',
							'#moving'
						)}
					</span>
				{/if}
			</h1>

			{#if !firstProbe && unread}
				<p class="text-xs text-muted-foreground">
					<span class="font-bold text-destructive">not read</span>
					{#if overview.coverage}· 0/{overview.coverage.total} kinds answered{/if}
				</p>
			{:else if !firstProbe}
				<p class="text-xs text-muted-foreground">
					{#if !errors.length && !warnings.length && reading === 'complete'}
						<span class="font-bold text-success">all clear</span> ·
					{:else if !errors.length && !warnings.length}
						<span class="font-bold text-foreground">nothing failing</span> in what was read ·
					{/if}
					<a href="#events" class="text-foreground hover:text-primary">
						{overview.events.length} warning events
					</a>
					{#if overview.capacity}
						· {overview.capacity.pods.running} pods running · {overview.capacity.nodes.length}
						{overview.capacity.nodes.length === 1 ? 'node' : 'nodes'}
					{/if}
				</p>
				{#if reading === 'partial' && overview.coverage}
					{@const c = overview.coverage}
					<!-- Named, not counted: "3 refused" says something is missing,
					     the kinds say whether it matters right now. -->
					<p class="text-xs text-muted-foreground">
						{#if c.refused.length}
							<span class="font-bold text-foreground">{c.refused.length} refused</span>
							{c.refused.join(', ')}{c.failed.length || c.truncated.length ? ' · ' : ''}
						{/if}
						{#if c.failed.length}
							<span class="font-bold text-foreground">{c.failed.length} unanswered</span>
							{c.failed.join(', ')}{c.truncated.length ? ' · ' : ''}
						{/if}
						{#if c.truncated.length}
							<span class="font-bold text-foreground">not to the end</span>
							{c.truncated.join(', ')}
						{/if}
					</p>
				{/if}
			{/if}
		</header>

		{#if unread && overview.coverage && !overview.loading}
			{@const c = overview.coverage}
			<div role="alert" class="flex items-start gap-2 border border-destructive/60 p-3 text-sm">
				<TriangleAlertIcon class="mt-0.5 size-4 shrink-0 text-destructive" />
				<div class="flex min-w-0 flex-col gap-1.5">
					{#if allRefused}
						<p class="font-semibold text-destructive">Access refused: nothing was read</p>
						<p class="text-xs break-words">
							The apiserver refused all {c.total} probes{actingAs?.user ? ' for' : ''}
							{#if actingAs?.user}
								<!-- The names a RoleBinding has to carry, prefix included,
								     each on its own line so a long group list stays legible. -->
								<span class="mt-1 block">user <span class="font-bold">{actingAs.user}</span></span>
								<span class="block">
									groups <span class="font-bold">
										{actingAs.groups.length ? actingAs.groups.join(', ') : 'none'}
									</span>
								</span>
							{/if}
							<span class="mt-1 block">Bind a role to one of these names, then refresh.</span>
						</p>
						{#if c.refusedMessage}
							<p class="text-xs break-words text-muted-foreground">{c.refusedMessage}</p>
						{/if}
					{:else if c.total}
						<p class="font-semibold text-destructive">No answer: nothing was read</p>
						<p class="text-xs break-words">
							None of the {c.total} probes came back. The counters stay unknown until one does.
						</p>
						{#if c.failedMessage ?? c.refusedMessage}
							<p class="text-xs break-words text-muted-foreground">
								{c.failedMessage ?? c.refusedMessage}
							</p>
						{/if}
					{:else}
						<p class="font-semibold text-destructive">Nothing to read</p>
						<p class="text-xs break-words">
							Discovery found none of the kinds the overview sweeps, not even pods.
						</p>
					{/if}
				</div>
			</div>
		{/if}

		{#if overview.error}
			<div role="alert" class="flex items-start gap-2 border border-destructive/60 p-3 text-sm">
				<TriangleAlertIcon class="mt-0.5 size-4 shrink-0 text-destructive" />
				<div class="min-w-0">
					<p class="font-semibold text-destructive">
						{unreached ? 'The cluster did not answer' : 'The probe did not complete'}
					</p>
					<p class="text-xs break-words text-muted-foreground">{overview.error}</p>
				</div>
			</div>
		{/if}

		{#if app.transport.kind !== 'demo' && unread && !overview.loading}
			<p class="text-xs text-muted-foreground">
				No cluster at hand?
				<button
					type="button"
					class="relative text-primary underline after:absolute after:-inset-3"
					onclick={() => enterDemo(resolve('/'))}
				>
					Try the demo
				</button>: an invented one, with nine things to repair.
			</p>
		{/if}

		<!-- One column on a phone — failures, then capacity, then events: broken
		     before full, full before history. Two on a desktop, capacity
		     standing to the right of the whole list. -->
		<div class="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]">
			<div class="flex min-w-0 flex-col gap-6 lg:col-start-1">
				{#if firstProbe && overview.loading}
					{#each { length: 3 }}
						<Skeleton class="h-20 w-full rounded-none" />
					{/each}
				{:else if !unread && !errors.length && !warnings.length && !overview.events.length}
					<p class="border border-dashed border-rule px-3 py-4 text-sm text-muted-foreground">
						No failing resource and no recent warning event {scope}{reading === 'partial'
							? ', in the kinds that could be read'
							: ''}. Everything the probe reads is in the
						<a href={resolve('/resources')} class="text-primary underline">kinds</a> list.
					</p>
				{/if}

				{@render findingPane('failing', 'failing', errors, 'error')}
			</div>

			<div
				class="flex min-w-0 flex-col gap-6 lg:sticky lg:top-0 lg:col-start-2 lg:row-span-2 lg:row-start-1"
			>
				{#if overview.capacity}
					<CapacityPanel capacity={overview.capacity} />
				{:else if firstProbe}
					<Skeleton class="h-48 w-full rounded-none" />
				{/if}
				{#if app.transport.kind === 'demo'}
					{#await import('$lib/demo/DemoFindings.svelte') then { default: DemoFindings }}
						<DemoFindings />
					{/await}
				{/if}
			</div>

			<!-- Watch and moving are already counted in the verdict; their lists
			     can wait until capacity has been read. -->
			<div class="flex min-w-0 flex-col gap-6 lg:col-start-1">
				{@render findingPane('watch', 'watch', warnings, 'warn')}
				{@render findingPane('moving', 'moving', moving, 'progressing')}
				{#if overview.events.length}
					<section id="events" class="pane scroll-mt-4 pt-3" aria-label="Warning events">
						<h2 class="pane-title">
							events
							<span class="font-normal text-muted-foreground">
								[{overview.events.length}] type=Warning
							</span>
						</h2>
						<ul>
							{#each overview.events as event (event.key)}
								{@const href = eventHref(event)}
								<li>
									<!-- A warning is only useful if you can reach what it warns
									     about. Not every kind resolves — an event can name a CRD
									     that has since been removed — so the row stays inert
									     rather than offering a link that leads nowhere. -->
									<svelte:element
										this={href ? 'a' : 'div'}
										{href}
										class={[
											'flex flex-col gap-0.5 px-3 py-2.5',
											href &&
												'transition-colors hover:bg-muted active:bg-primary active:text-primary-foreground active:*:text-primary-foreground'
										]}
									>
										<div class="flex items-baseline gap-2">
											<span class="min-w-0 flex-1 truncate text-sm font-semibold text-warning">
												{event.reason}
											</span>
											<span class="shrink-0 text-xs text-muted-foreground">
												{age(event.at, now)}{event.count > 1 ? ` ×${event.count}` : ''}
											</span>
										</div>
										<p class="truncate text-xs text-foreground/70">
											{event.namespace ? `${event.namespace} · ` : ''}{event.object}
										</p>
										<p class="line-clamp-3 text-xs text-muted-foreground">{event.message}</p>
									</svelte:element>
								</li>
							{/each}
						</ul>
					</section>
				{/if}
			</div>
		</div>
	</div>
</div>
