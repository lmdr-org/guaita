<script lang="ts">
	import { onDestroy } from 'svelte';
	import { getTransport } from '$lib/transport';
	import type { KubeObject } from '$lib/kube/types';
	import { getAppState } from '$lib/stores/context';
	import { Button } from '$lib/components/ui/button';
	import * as Select from '$lib/components/ui/select';
	import * as ToggleGroup from '$lib/components/ui/toggle-group';
	import * as InputGroup from '$lib/components/ui/input-group';
	import ArrowDownIcon from '@lucide/svelte/icons/arrow-down';
	import SearchIcon from '@lucide/svelte/icons/search';
	import PlayIcon from '@lucide/svelte/icons/play';
	import PauseIcon from '@lucide/svelte/icons/pause';

	type Props = { pod: KubeObject };
	let { pod }: Props = $props();

	const app = getAppState();

	const transport = getTransport();

	/** Ring buffer: past this, the mobile webview eventually gets killed. */
	const MAX_LINES = 10_000;

	const containers = $derived([
		...((pod.spec?.initContainers ?? []) as Array<{ name: string }>).map((c) => c.name),
		...((pod.spec?.containers ?? []) as Array<{ name: string }>).map((c) => c.name)
	]);

	let container = $state<string>('');
	let tail = $state('500');
	let previous = $state(false);
	let following = $state(true);
	let lines = $state<string[]>([]);
	let error = $state<string | undefined>(undefined);
	let viewport = $state<HTMLElement | null>(null);
	/** Releases auto-scroll as soon as the user scrolls up on their own. */
	let stuckToBottom = $state(true);
	let query = $state('');

	/**
	 * Client-side filtering over the ring buffer: substring, case-insensitive.
	 * Not a regex — on a phone it is slow to type, easy to get wrong, and running
	 * one over ten thousand lines on every keystroke is what makes a log view
	 * feel broken. There is no server-side grep to delegate to either.
	 */
	const visible = $derived.by(() => {
		const q = query.trim().toLowerCase();
		return q ? lines.filter((l) => l.toLowerCase().includes(q)) : lines;
	});

	/** Splits a line around the matches so they can be marked. */
	function segments(line: string): Array<{ text: string; hit: boolean }> {
		const q = query.trim();
		if (!q) return [{ text: line, hit: false }];
		const out: Array<{ text: string; hit: boolean }> = [];
		const lower = line.toLowerCase();
		const needle = q.toLowerCase();
		let i = 0;
		for (;;) {
			const at = lower.indexOf(needle, i);
			if (at === -1) break;
			if (at > i) out.push({ text: line.slice(i, at), hit: false });
			out.push({ text: line.slice(at, at + needle.length), hit: true });
			i = at + needle.length;
		}
		if (i < line.length) out.push({ text: line.slice(i), hit: false });
		return out;
	}

	let controller: AbortController | undefined;

	$effect(() => {
		if (!container && containers.length) container = containers[containers.length - 1];
	});

	$effect(() => {
		// Any change to these parameters restarts the stream from scratch:
		// mixing two containers in the same buffer would make no sense.
		const args = {
			namespace: pod.metadata.namespace!,
			name: pod.metadata.name,
			container,
			tailLines: Number(tail),
			previous,
			follow: following
		};
		if (!args.container) return;

		controller?.abort();
		const ac = new AbortController();
		controller = ac;
		lines = [];
		error = undefined;

		void (async () => {
			try {
				for await (const line of transport.logs(
					{ namespace: args.namespace, pod: args.name, container: args.container },
					{
						container: args.container,
						follow: args.follow,
						tailLines: args.tailLines,
						previous: args.previous
					},
					ac.signal
				)) {
					if (ac.signal.aborted) return;
					// Reassignment rather than push: that is what `$state` observes.
					lines = lines.length >= MAX_LINES ? [...lines.slice(1), line] : [...lines, line];
				}
			} catch (e) {
				if (!ac.signal.aborted) error = e instanceof Error ? e.message : String(e);
			}
		})();

		return () => ac.abort();
	});

	// Auto-scroll only if the user stayed at the bottom. Otherwise the "new"
	// button appears: nothing is more irritating than being yanked downwards on
	// every incoming line.
	$effect(() => {
		visible.length;
		if (stuckToBottom && viewport) viewport.scrollTop = viewport.scrollHeight;
	});

	function onScroll(event: Event) {
		const el = event.currentTarget as HTMLElement;
		stuckToBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
	}

	function scrollToBottom() {
		stuckToBottom = true;
		if (viewport) viewport.scrollTop = viewport.scrollHeight;
	}

	onDestroy(() => controller?.abort());
</script>

<div class="flex min-h-0 flex-1 flex-col gap-2">
	<div class="flex items-center gap-1.5 px-3">
		<Select.Root type="single" bind:value={container}>
			<Select.Trigger class="h-8 w-auto min-w-0 flex-1 text-xs">
				{container || 'Container'}
			</Select.Trigger>
			<Select.Content>
				<Select.Group>
					{#each containers as name (name)}
						<Select.Item value={name}>{name}</Select.Item>
					{/each}
				</Select.Group>
			</Select.Content>
		</Select.Root>

		<ToggleGroup.Root type="single" bind:value={tail} size="sm" variant="outline">
			<ToggleGroup.Item value="100" class="text-xs">100</ToggleGroup.Item>
			<ToggleGroup.Item value="500" class="text-xs">500</ToggleGroup.Item>
			<ToggleGroup.Item value="2000" class="text-xs">2k</ToggleGroup.Item>
		</ToggleGroup.Root>

		<Button
			variant={following ? 'secondary' : 'outline'}
			size="sm"
			class="shrink-0 px-2 text-xs"
			onclick={() => (following = !following)}
		>
			<!-- The button says what clicking does, not what the current state is:
			     a control labelled with its own state is read backwards. -->
			{#if following}
				<PauseIcon data-icon="inline-start" />
				Pause
			{:else}
				<PlayIcon data-icon="inline-start" />
				Follow
			{/if}
		</Button>

		<Button
			variant={previous ? 'secondary' : 'outline'}
			size="sm"
			class="shrink-0 px-2 text-xs"
			onclick={() => (previous = !previous)}
		>
			Prev
		</Button>
	</div>

	<div class="px-3">
		<InputGroup.Root>
			<InputGroup.Addon><SearchIcon /></InputGroup.Addon>
			<InputGroup.Input
				bind:value={query}
				placeholder="Search in the buffer"
				autocapitalize="off"
				autocorrect="off"
				spellcheck="false"
			/>
			{#if query.trim()}
				<InputGroup.Addon align="inline-end">
					<span class="text-xs text-muted-foreground tabular-nums">
						{visible.length}/{lines.length}
					</span>
				</InputGroup.Addon>
			{/if}
		</InputGroup.Root>
	</div>

	{#if error}
		<p class="px-3 text-xs text-destructive">{error}</p>
	{/if}

	<div class="relative min-h-0 flex-1">
		<div
			bind:this={viewport}
			onscroll={onScroll}
			class="absolute inset-0 overflow-auto rounded-md bg-muted/40 p-2 leading-relaxed no-scroll-anchor"
			style="font-size: {app.fonts.logs.size}px; font-family: {app.fonts.logs.family};"
		>
			{#each visible as line, i (i)}
				<div class="break-all whitespace-pre-wrap">
					{#each segments(line) as part, j (j)}{#if part.hit}<mark
								class="rounded-[2px] bg-warning/30 text-foreground"
							>
								{part.text}
							</mark>{:else}{part.text}{/if}{/each}
				</div>
			{:else}
				<p class="p-2 text-muted-foreground">
					{query.trim() ? `No line matches “${query}”.` : 'No lines yet.'}
				</p>
			{/each}
		</div>

		{#if !stuckToBottom}
			<Button
				size="sm"
				class="absolute bottom-3 left-1/2 -translate-x-1/2"
				onclick={scrollToBottom}
			>
				<ArrowDownIcon data-icon="inline-start" />
				New
			</Button>
		{/if}
	</div>
</div>
