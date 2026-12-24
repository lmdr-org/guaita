<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { gvrKey } from '$lib/kube/path';
	import type { Tone } from '$lib/kube/health';
	import { gvrFromParams, resourceDetailHref } from '$lib/routes';
	import { media } from '$lib/media.svelte';
	import { isTyping } from '$lib/shortcut';
	import { getAppState } from '$lib/stores/context';
	import { PodMetrics, podKey } from '$lib/stores/podMetrics.svelte';
	import { against } from '$lib/kube/resources';
	import { bytes, millicores } from '$lib/kube/format';
	import { followVisibility, ResourceWatch, type Row } from '$lib/stores/watch.svelte';
	import { getTransport } from '$lib/transport';
	import FreshnessBar from '$lib/components/FreshnessBar.svelte';
	import HealthBadge from '$lib/components/HealthBadge.svelte';
	import VirtualList from '$lib/components/VirtualList.svelte';
	import KeyBar, { type KeyAction } from '$lib/components/tui/KeyBar.svelte';
	import { freshness } from '$lib/stores/freshness.svelte';
	import StarIcon from '@lucide/svelte/icons/star';
	import XIcon from '@lucide/svelte/icons/x';

	const app = getAppState();
	const transport = getTransport();
	const watch = new ResourceWatch(transport);

	let filter = $state('');
	let tone = $state('all');
	let filterInput = $state<HTMLInputElement | null>(null);
	let list = $state<{ scrollToIndex: (index: number) => void } | undefined>(undefined);

	/**
	 * Severity buckets rather than raw status text. The prompt already matches
	 * `Running` or `CrashLoopBackOff` exactly; what it cannot do is answer "show
	 * me everything unhappy" across kinds whose status columns share no
	 * vocabulary — a Pod says `Pending`, a Kustomization says `False`.
	 */
	const TONES = [
		{ value: 'all', label: 'all' },
		{ value: 'bad', label: 'failing' },
		{ value: 'progressing', label: 'moving' },
		{ value: 'ok', label: 'ok' }
	];

	const gvr = $derived(gvrFromParams(page.params as Parameters<typeof gvrFromParams>[0]));

	/**
	 * k9s's pod columns. Only for pods, and only where they fit: on a phone the
	 * row is two lines of prose and seven more numbers would make it unreadable.
	 */
	const isPods = $derived(gvr.group === '' && gvr.resource === 'pods');
	const metrics = new PodMetrics(app);

	$effect(() => {
		if (!isPods) return;
		void app.epoch;
		metrics.start(app.namespace || undefined);
		return () => metrics.stop();
	});

	const METRIC_COLUMNS = ['CPU', '%CPU/R', '%CPU/L', 'MEM', '%MEM/R', '%MEM/L'];

	/**
	 * How much of `-o wide` the row can actually hold. Every column has a floor,
	 * and past the width they add up to, the grid overflows and cuts the name —
	 * the one column you read. So a laptop-width table drops the limit
	 * percentages and the tail of the wide columns; a big screen gets all of it.
	 */
	let innerWidth = $state(0);
	const roomy = $derived(innerWidth >= 1600);
	const metricIndexes = $derived(roomy ? [0, 1, 2, 3, 4, 5] : [0, 1, 3, 4]);
	const metricColumns = $derived(metricIndexes.map((i) => METRIC_COLUMNS[i]));

	/** `—` and not `0%` when there is no budget: the question does not apply. */
	const pct = (n: number | undefined) => (n === undefined ? '—' : `${n}%`);

	function metricCells(row: Row): string[] {
		const usage = metrics.rows.get(podKey(row.namespace, row.name));
		if (!usage) return metricColumns.map(() => '');
		const all = [
			millicores(usage.usage.cpu),
			pct(against(usage.usage.cpu, usage.requests.cpu)),
			pct(against(usage.usage.cpu, usage.limits.cpu)),
			bytes(usage.usage.memory),
			pct(against(usage.usage.memory, usage.requests.memory)),
			pct(against(usage.usage.memory, usage.limits.memory))
		];
		return metricIndexes.map((i) => all[i]);
	}
	const key = $derived(gvrKey(gvr));
	const resource = $derived(app.discovery?.byKey[key]);
	const title = $derived(resource?.kind ?? gvr.resource);
	const pinned = $derived(app.favourites.includes(key));
	const scopeLabel = $derived(
		resource && !resource.namespaced ? 'cluster' : app.namespace || 'all'
	);

	// One watch, and only one, on the view being shown. That is the trade-off
	// of using the Table API: the columns come from the apiserver, so every
	// resource or namespace change restarts the stream.
	$effect(() => {
		// Restart on a cluster switch. Discovery being replaced already forces
		// this in practice; reading the epoch says so on purpose, because a view
		// still showing the previous cluster is the one defect this application
		// cannot afford.
		void app.epoch;
		const namespaced = resource?.namespaced ?? true;
		watch.start({
			gvr,
			kind: resource?.kind,
			namespace: namespaced ? app.namespace || undefined : undefined,
			format: 'table'
		});
		return () => watch.stop();
	});

	$effect(() => followVisibility(watch));

	$effect(() =>
		freshness.report(
			watch.status === 'live'
				? 'live'
				: watch.status === 'reconnecting' || watch.status === 'stale'
					? 'stale'
					: watch.status === 'error'
						? 'lost'
						: undefined
		)
	);

	// On a phone only `priority: 0` columns fit: `-o wide` columns overflow the
	// row and make it unreadable. A wide viewport has room for both, which is
	// exactly the difference between `kubectl get` and `kubectl get -o wide`.
	const nameIndex = $derived(watch.columns.findIndex((c) => c.name.toLowerCase() === 'name'));
	const extraColumns = $derived(
		watch.columns
			.map((column, index) => ({ column, index }))
			.filter(({ column, index }) => index !== nameIndex && (media.wide || !column.priority))
			.slice(0, media.wide ? (isPods && !roomy ? 4 : 6) : 3)
	);

	const rows = $derived.by(() => {
		const q = filter.trim().toLowerCase();

		const matchesTone = (t: string) =>
			tone === 'all' ||
			(tone === 'bad' && (t === 'error' || t === 'warn')) ||
			(tone === 'progressing' && t === 'progressing') ||
			(tone === 'ok' && (t === 'ok' || t === 'unknown'));

		return watch.rows.filter((r) => {
			if (!matchesTone(r.health.tone)) return false;
			if (!q) return true;
			return (
				r.name.toLowerCase().includes(q) ||
				(r.namespace ?? '').toLowerCase().includes(q) ||
				r.cells.some((cell) =>
					String(cell ?? '')
						.toLowerCase()
						.includes(q)
				)
			);
		});
	});

	/** How many rows each bucket would show, so an empty filter is obvious. */
	const counts = $derived.by(() => {
		let bad = 0;
		let progressing = 0;
		let ok = 0;
		for (const r of watch.rows) {
			if (r.health.tone === 'error' || r.health.tone === 'warn') bad++;
			else if (r.health.tone === 'progressing') progressing++;
			else ok++;
		}
		return { all: watch.rows.length, bad, progressing, ok } as Record<string, number>;
	});

	/**
	 * Shared grid template, so the columns line up from one row to the next.
	 *
	 * The name is a track like any other rather than whatever is left over: with
	 * fixed-width columns it was the name — the one column you actually read —
	 * that absorbed every shortfall, down to 86px on a 1920px screen. It gets a
	 * floor and twice the share; the rest may shrink instead.
	 */
	const showMetrics = $derived(isPods && metrics.available);

	const template = $derived(
		[
			'minmax(16rem, 4fr)',
			...(app.namespace ? [] : ['minmax(8rem, 1.2fr)']),
			...extraColumns.map(({ column }) =>
				/restart/i.test(column.name) ? 'minmax(7.5rem, 1fr)' : 'minmax(4rem, 1fr)'
			),
			// Numbers, so they need less room than a name and should not stretch.
			...(showMetrics ? metricColumns.map(() => 'minmax(3.5rem, 0.5fr)') : [])
		].join(' ')
	);

	function cell(row: Row, index: number): string {
		const value = row.cells[index];
		return value === null || value === undefined ? '' : String(value);
	}

	/** k9s colours the whole row by state; the name carries it here. */
	const NAME_INK: Record<Tone, string> = {
		ok: '',
		unknown: '',
		progressing: 'text-progressing',
		warn: 'text-warning',
		error: 'text-destructive'
	};

	// ---------------------------------------------------------------------
	// The cursor
	//
	// A row under the cursor is a row you are about to act on. The keyboard
	// moves it with j/k like k9s; a phone puts it down with a long press, since
	// a tap already means "open". Either way the key bar offers that row's
	// actions, and the letters on the caps are the desktop shortcuts.
	// ---------------------------------------------------------------------

	let cursor = $state<number | undefined>(undefined);
	const current = $derived(cursor === undefined ? undefined : rows[cursor]);

	// The cursor points at a position, so anything that reshapes the list —
	// a filter, a namespace, another kind — lifts it rather than leaving it on
	// whichever row slid underneath.
	$effect(() => {
		void [filter, tone, key, app.namespace, app.epoch];
		cursor = undefined;
	});
	$effect(() => {
		if (cursor !== undefined && cursor >= rows.length)
			cursor = rows.length ? rows.length - 1 : undefined;
	});

	/**
	 * Fades a line out only when it is actually cut. The row is re-measured when
	 * its data changes, since the virtual list reuses the element for another
	 * row as you scroll.
	 */
	function fadeWhenClipped(row: Row) {
		return (node: HTMLElement) => {
			void row.cells;
			node.toggleAttribute('data-clipped', node.scrollWidth > node.clientWidth + 1);
		};
	}

	function detail(row: Row, tab?: string): string {
		const href = resourceDetailHref(gvr, row.name, row.namespace);
		return tab ? `${href}?tab=${tab}` : href;
	}

	const actions = $derived.by((): KeyAction[] => {
		const row = current;
		if (!row) return [];
		const go = (tab?: string) => () => void goto(detail(row, tab));
		return [
			{ key: '⏎', label: 'open', run: go() },
			...(isPods
				? [
						{ key: 'l', label: 'logs', run: go('logs') },
						{ key: 's', label: 'shell', run: go('shell') }
					]
				: []),
			{ key: 'y', label: 'yaml', run: go('yaml') },
			{ key: 'g', label: 'graph', run: go('graph') }
		];
	});

	function move(to: number) {
		if (!rows.length) return;
		cursor = Math.max(0, Math.min(rows.length - 1, to));
		list?.scrollToIndex(cursor);
	}

	function onKeydown(event: KeyboardEvent) {
		if (event.metaKey || event.ctrlKey || event.altKey) return;

		if (isTyping(event.target)) {
			// The filter hands the keyboard back to the list on Escape or Enter,
			// the way `/` returns to the table in k9s.
			if (event.target === filterInput && (event.key === 'Escape' || event.key === 'Enter')) {
				filterInput?.blur();
				if (event.key === 'Enter') move(0);
			}
			return;
		}

		switch (event.key) {
			case '/':
				event.preventDefault();
				filterInput?.focus();
				return;
			case 'j':
			case 'ArrowDown':
				event.preventDefault();
				move(cursor === undefined ? 0 : cursor + 1);
				return;
			case 'k':
			case 'ArrowUp':
				event.preventDefault();
				move(cursor === undefined ? 0 : cursor - 1);
				return;
			case 'Escape':
				if (cursor !== undefined) cursor = undefined;
				else if (filter) filter = '';
				return;
		}

		if (!current) return;
		const shortcut = event.key === 'Enter' ? '⏎' : event.key;
		const action = actions.find((a) => a.key === shortcut);
		if (action) {
			event.preventDefault();
			action.run();
		}
	}

	// Long press, measured by hand: `contextmenu` would do it on Android, but
	// not in iOS Safari, and there it would also open the link preview.
	let pressTimer: ReturnType<typeof setTimeout> | undefined;
	let pressedAt: { x: number; y: number } | undefined;
	let suppressClick = false;

	function pressStart(event: PointerEvent, index: number) {
		if (event.pointerType === 'mouse') return;
		pressedAt = { x: event.clientX, y: event.clientY };
		clearTimeout(pressTimer);
		pressTimer = setTimeout(() => {
			cursor = index;
			suppressClick = true;
			navigator.vibrate?.(8);
		}, 420);
	}

	function pressMove(event: PointerEvent) {
		// A scroll is not a press.
		if (pressedAt && Math.hypot(event.clientX - pressedAt.x, event.clientY - pressedAt.y) > 8) {
			clearTimeout(pressTimer);
			pressedAt = undefined;
		}
	}

	function pressEnd() {
		clearTimeout(pressTimer);
		pressedAt = undefined;
	}

	function onRowClick(event: MouseEvent) {
		if (suppressClick) {
			event.preventDefault();
			suppressClick = false;
		}
	}
</script>

<svelte:head><title>{title} — Guaita</title></svelte:head>
<svelte:window onkeydown={onKeydown} bind:innerWidth />

<div class="relative flex min-h-0 flex-1 flex-col">
	<!-- The view title, the way k9s prints it: `Pods(all)[116]`. -->
	<div class="flex items-center gap-2 px-3 pt-3 md:px-6 md:pt-5">
		<h1 class="min-w-0 flex-1 truncate text-xl font-bold">
			<span class="text-primary">{title}</span><span
				class="text-base font-normal text-muted-foreground"
			>
				({scopeLabel})[{rows.length}{rows.length !== watch.rows.length
					? `/${watch.rows.length}`
					: ''}]
			</span>
		</h1>
		<button
			type="button"
			aria-label={pinned ? 'Unpin from the sidebar' : 'Pin to the sidebar'}
			aria-pressed={pinned}
			onclick={() => app.toggleFavourite(key)}
			class={[
				'flex size-9 items-center justify-center transition-colors',
				pinned ? 'text-primary' : 'text-muted-foreground hover:text-foreground'
			]}
		>
			<StarIcon class={['size-[1.125rem]', pinned && 'fill-current']} strokeWidth={1.75} />
		</button>
	</div>

	<div class="flex flex-col gap-2 px-3 pt-2 pb-2.5 md:flex-row md:items-center md:px-6">
		<!-- The filter is k9s's `/`: typed after a slash, applied as you go. -->
		<label
			class="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-[2px] border border-rule px-2.5 focus-within:border-primary md:max-w-md"
		>
			<span aria-hidden="true" class="font-bold text-primary">/</span>
			<input
				bind:this={filterInput}
				bind:value={filter}
				placeholder="filter name, namespace, status"
				aria-label="Filter"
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

		<div role="radiogroup" aria-label="State" class="flex h-10 gap-px md:h-9">
			{#each TONES as option (option.value)}
				{@const n = counts[option.value] ?? 0}
				{@const on = tone === option.value}
				<button
					type="button"
					role="radio"
					aria-checked={on}
					onclick={() => (tone = option.value)}
					class={[
						'flex flex-1 items-baseline justify-center gap-1.5 rounded-[2px] px-2.5 pt-2.5 text-xs transition-colors md:flex-none md:pt-2',
						on ? 'bg-primary font-semibold text-primary-foreground' : 'hover:bg-muted',
						!on && !n && option.value !== 'all' && 'ghost'
					]}
				>
					{option.label}
					<span class={['font-semibold', !on && n && option.value === 'bad' && 'text-destructive']}>
						{n}
					</span>
				</button>
			{/each}
		</div>
	</div>

	<FreshnessBar status={watch.status} error={watch.error} onretry={() => watch.resume()} />

	<!-- Column headers only where the columns are actually aligned. On a phone
	     the row is two lines of prose, and a header would label nothing. -->
	{#if extraColumns.length}
		<div
			class="hidden items-baseline gap-3 border-y border-rule bg-card px-6 py-1.5 text-[0.6875rem] font-semibold tracking-wide text-muted-foreground uppercase md:flex"
		>
			<div
				class="grid min-w-0 flex-1 items-baseline gap-3 overflow-hidden"
				style:grid-template-columns={template}
			>
				<span class="truncate">Name</span>
				{#if !app.namespace}
					<span class="truncate">Namespace</span>
				{/if}
				{#each extraColumns as { column } (column.name)}
					<span class="truncate">{column.name}</span>
				{/each}
				{#if showMetrics}
					{#each metricColumns as column (column)}
						<span class="truncate">{column}</span>
					{/each}
				{/if}
			</div>
			<!-- Same fixed width as the status box in each row. A box sized to its
			     own label — "1/1" against "Completed" — makes every row's grid a
			     different width, and the columns stop lining up with the header. -->
			<span class="w-3 shrink-0"></span>
		</div>
	{:else}
		<div class="border-t border-rule md:hidden"></div>
	{/if}

	<VirtualList bind:this={list} items={rows} rowHeight={media.desktop ? 40 : 60}>
		{#snippet row(item: Row, index: number)}
			{@const selected = cursor === index}
			<a
				href={detail(item)}
				onclick={onRowClick}
				onpointerdown={(e) => pressStart(e, index)}
				onpointermove={pressMove}
				onpointerup={pressEnd}
				onpointercancel={pressEnd}
				oncontextmenu={(e) => e.preventDefault()}
				aria-current={selected ? 'true' : undefined}
				class={[
					'flex h-full items-center gap-3 border-b border-rule/60 px-3 transition-colors duration-100 select-none md:px-6',
					selected
						? 'bg-primary text-primary-foreground *:text-primary-foreground'
						: 'hover:bg-muted active:bg-muted'
				]}
			>
				<!-- One grid on desktop so the columns line up between rows; on a
				     phone the same markup falls back to two lines of prose. -->
				<div
					class="min-w-0 flex-1 md:grid md:items-baseline md:gap-3 md:overflow-hidden"
					style:grid-template-columns={template}
				>
					<div
						title={item.name}
						class={[
							'min-w-0 truncate text-sm font-semibold md:font-medium',
							!selected && NAME_INK[item.health.tone]
						]}
					>
						{item.name}
					</div>

					<div
						class={[
							// Each field keeps its width and the line fades out at its end:
							// four fields each cut to a letter say nothing at all.
							'flex gap-2.5 overflow-hidden text-xs whitespace-nowrap *:shrink-0 md:hidden',
							'data-clipped:mask-r-from-85% data-clipped:mask-r-to-100%',
							selected ? '' : 'text-muted-foreground'
						]}
						{@attach fadeWhenClipped(item)}
					>
						{#if item.namespace && !app.namespace}
							<span class={selected ? '' : 'text-foreground/70'}>{item.namespace}</span>
						{/if}
						{#each extraColumns as { column, index: col } (column.name)}
							{@const value = cell(item, col)}
							{#if value}
								<span>{value}</span>
							{/if}
						{/each}
					</div>

					{#if !app.namespace}
						<span
							class={['hidden truncate text-xs md:block', selected ? '' : 'text-muted-foreground']}
						>
							{item.namespace ?? ''}
						</span>
					{/if}
					{#each extraColumns as { column, index: col } (column.name)}
						<span
							class={['hidden truncate text-xs md:block', selected ? '' : 'text-muted-foreground']}
						>
							{cell(item, col)}
						</span>
					{/each}
					{#if showMetrics}
						{#each metricCells(item) as value, i (metricColumns[i])}
							<span
								class={[
									'hidden truncate text-xs md:block',
									selected ? '' : 'text-muted-foreground'
								]}
							>
								{value}
							</span>
						{/each}
					{/if}
				</div>
				<!-- On a phone the status word, only where it adds something — a
				     healthy row's READY is already on its second line. On a desktop
				     the STATUS column already says it, so the cell alone marks the
				     row and the width goes to the name. -->
				<div class="flex w-24 shrink-0 justify-end overflow-hidden md:hidden">
					<HealthBadge
						health={item.health}
						inverted={selected}
						showLabel={item.health.tone !== 'ok'}
					/>
				</div>
				<div class="hidden w-3 shrink-0 justify-end md:flex">
					<HealthBadge health={item.health} inverted={selected} showLabel={false} />
				</div>
			</a>
		{/snippet}

		{#snippet empty()}
			<div class="flex flex-col items-start gap-2 px-3 py-10 text-sm md:px-6">
				{#if watch.status === 'loading'}
					<p class="text-muted-foreground">
						watching {title.toLowerCase()}<span class="blink text-primary">_</span>
					</p>
				{:else if filter.trim() || tone !== 'all'}
					<p>
						No {title} matches
						{filter.trim() ? `“${filter.trim()}”` : ''}{tone !== 'all'
							? ` in ${TONES.find((t) => t.value === tone)?.label}`
							: ''}.
					</p>
					<button
						type="button"
						class="text-primary underline underline-offset-4"
						onclick={() => {
							filter = '';
							tone = 'all';
						}}
					>
						Clear the filter
					</button>
				{:else}
					<p>No {title} in {app.namespace || 'the cluster'}.</p>
					{#if app.namespace && resource?.namespaced}
						<button
							type="button"
							class="text-primary underline underline-offset-4"
							onclick={() => app.setNamespace('')}
						>
							Look in every namespace
						</button>
					{/if}
				{/if}
			</div>
		{/snippet}
	</VirtualList>

	{#if current}
		<!-- Above the dock on a phone, at the foot of the table on a desktop:
		     wherever the thumb or the eye already is. -->
		<KeyBar
			subject={current.name}
			detail={current.namespace}
			{actions}
			onclose={() => (cursor = undefined)}
			class="fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-20 md:absolute md:bottom-0"
		/>
	{:else if media.desktop && rows.length}
		<p
			class="border-t border-rule px-6 py-1.5 text-[0.6875rem] text-muted-foreground"
			aria-hidden="true"
		>
			<span class="keycap">j</span><span class="ml-1 keycap">k</span> move
			<span class="ml-3 keycap">⏎</span> open
			<span class="ml-3 keycap">/</span> filter
			<span class="ml-3 keycap">:</span> go to
		</p>
	{/if}
</div>
