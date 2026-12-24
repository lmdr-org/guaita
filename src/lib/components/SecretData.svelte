<script lang="ts">
	import type { KubeObject } from '$lib/kube/types';
	import { Button } from '$lib/components/ui/button';
	import CopyIcon from '@lucide/svelte/icons/copy';
	import EyeIcon from '@lucide/svelte/icons/eye';
	import EyeOffIcon from '@lucide/svelte/icons/eye-off';
	import { toast } from 'svelte-sonner';

	/**
	 * A Secret's contents, hidden until asked for — k9s's `x`.
	 *
	 * Hiding guards against the person behind you and against a screenshot, not
	 * against the user: anyone who can open this page can already run
	 * `kubectl get secret -o yaml`. So it is one tap, not a confirmation dialog —
	 * pretending otherwise would be theatre that only slows the legitimate case.
	 */

	type Props = { object: KubeObject };
	let { object }: Props = $props();

	let revealed = $state(false);

	type Entry = { key: string; value: string; bytes: number; binary: boolean };

	const entries = $derived.by((): Entry[] => {
		const data = (object.data ?? {}) as Record<string, string>;
		return Object.entries(data)
			.map(([key, encoded]) => {
				try {
					const raw = atob(encoded);
					// A key holding a certificate or a keystore is bytes, not text.
					// Printing it gives pages of mojibake that bury the keys that
					// matter, so name it instead.
					const binary = /[\u0000-\u0008\u000e-\u001f]/.test(raw);
					const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
					return {
						key,
						value: binary ? '' : new TextDecoder().decode(bytes),
						bytes: raw.length,
						binary
					};
				} catch {
					return { key, value: '', bytes: 0, binary: true };
				}
			})
			.sort((a, b) => a.key.localeCompare(b.key));
	});

	async function copy(entry: Entry) {
		try {
			await navigator.clipboard.writeText(entry.value);
			toast.success(`${entry.key} copied`);
		} catch {
			toast.error('The clipboard is not available here');
		}
	}
</script>

{#if entries.length}
	<div data-slot="secret-data" class="flex flex-col gap-2">
		<div class="flex items-center justify-between gap-2">
			<h3 class="text-[1.17em] font-medium">
				Data
				<span class="font-normal text-muted-foreground">({entries.length})</span>
			</h3>
			<Button size="sm" variant="outline" class="text-[1em]" onclick={() => (revealed = !revealed)}>
				{#if revealed}<EyeOffIcon data-icon="inline-start" />{:else}<EyeIcon
						data-icon="inline-start"
					/>{/if}
				{revealed ? 'Hide' : 'Reveal'}
			</Button>
		</div>

		<div class="divide-y divide-rule/60 border border-rule">
			{#each entries as entry (entry.key)}
				<div class="flex flex-col gap-1 px-3 py-2">
					<div class="flex items-baseline justify-between gap-2">
						<span class="truncate text-[1em] font-medium">{entry.key}</span>
						<span class="shrink-0 text-[0.92em] text-muted-foreground tabular-nums">
							{entry.bytes} B
						</span>
					</div>

					{#if entry.binary}
						<p class="text-[0.92em] text-muted-foreground">binary — not shown as text</p>
					{:else if revealed}
						<div class="flex items-start gap-1.5">
							<pre
								class="min-w-0 flex-1 overflow-x-auto font-mono text-[0.92em] break-all whitespace-pre-wrap">{entry.value}</pre>
							<Button
								size="icon"
								variant="ghost"
								class="size-6 shrink-0"
								aria-label="Copy {entry.key}"
								onclick={() => copy(entry)}
							>
								<CopyIcon class="size-3.5" />
							</Button>
						</div>
					{:else}
						<p class="font-mono text-[0.92em] tracking-widest text-muted-foreground select-none">
							{'\u2022'.repeat(Math.min(32, Math.max(8, entry.bytes)))}
						</p>
					{/if}
				</div>
			{/each}
		</div>
	</div>
{/if}
