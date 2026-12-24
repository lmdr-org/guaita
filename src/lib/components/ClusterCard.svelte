<script lang="ts">
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { nativeContexts, type KubeContextInfo } from '$lib/transport/tauri';
	import { getTransport } from '$lib/transport';
	import { getAppState } from '$lib/stores/context';
	import type { HandsetIdentity } from '$lib/server/handset';
	import type { PairingLink } from '$lib/pairing-link';
	import ScanPairing from '$lib/components/ScanPairing.svelte';
	import * as Card from '$lib/components/ui/card';
	import * as Field from '$lib/components/ui/field';
	import * as AlertDialog from '$lib/components/ui/alert-dialog';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Spinner } from '$lib/components/ui/spinner';
	import { Textarea } from '$lib/components/ui/textarea';
	import { Input } from '$lib/components/ui/input';
	import { Separator } from '$lib/components/ui/separator';
	import CheckIcon from '@lucide/svelte/icons/check';
	import PlugIcon from '@lucide/svelte/icons/plug-zap';
	import ScanIcon from '@lucide/svelte/icons/scan-qr-code';

	const transport = getTransport();
	const app = getAppState();

	let contexts = $state<KubeContextInfo[]>([]);
	let current = $state<string | null>(null);
	let pasted = $state('');
	let busy = $state(false);
	let testing = $state(false);
	let result = $state<{ ok: boolean; message: string } | undefined>(undefined);
	let confirmForget = $state(false);
	let fileInput = $state<HTMLInputElement | undefined>(undefined);
	let pairHost = $state('');
	let pairCode = $state('');
	let pairing = $state(false);
	let scanning = $state(false);
	/** Who this phone became, as the apiserver confirmed it. */
	let paired = $state<HandsetIdentity | undefined>(undefined);

	/**
	 * Redeems a pairing code shown by the web application.
	 *
	 * The handset never receives the server's own credential: it gets a
	 * short-lived token scoped to the signed-in user, which is why this asks for
	 * a code rather than offering to paste a kubeconfig from the cluster.
	 */
	async function pair() {
		const host = pairHost
			.trim()
			.replace(/^https?:\/\//, '')
			.replace(/\/+$/, '');
		if (!host || !pairCode.trim()) return;

		pairing = true;
		try {
			// A webview reports a refused origin, a login page and a dead host with
			// the same two words, so the three are named here.
			const res = await fetch(`https://${host}/api/pair/claim`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ code: pairCode.trim() })
			}).catch(() => {
				throw new Error(
					`No usable answer from ${host}. Check the address and the network; if the web ` +
						'application sits behind a sign-in proxy, it has to let /api/pair/claim through.'
				);
			});
			if (!res.ok) {
				const body = await res.json().catch(() => ({ message: res.statusText }));
				throw new Error(body.message ?? res.statusText);
			}
			const { kubeconfig, handset } = (await res.json()) as {
				kubeconfig: string;
				handset?: HandsetIdentity;
			};
			pairCode = '';
			paired = handset;
			await importConfig(kubeconfig);
		} catch (e) {
			toast.error('Pairing failed', { description: e instanceof Error ? e.message : String(e) });
		} finally {
			pairing = false;
		}
	}

	/** Into the two fields as well: they say which address is being called. */
	function scanned(link: PairingLink) {
		pairHost = link.host;
		pairCode = link.code;
		void pair();
	}

	const active = $derived(contexts.find((c) => c.name === current));

	/**
	 * A private address only answers from inside the network that owns it. It is
	 * the single most common reason the app works at home and not on mobile
	 * data, so it is worth saying before the user hits a timeout.
	 */
	const isPrivate = $derived.by(() => {
		const host = active?.server?.replace(/^\w+:\/\//, '').split(':')[0] ?? '';
		return /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|.*\.local$)/.test(host);
	});

	async function refresh() {
		try {
			[contexts, current] = await Promise.all([nativeContexts.list(), nativeContexts.current()]);
		} catch (e) {
			toast.error('Cannot read the contexts', { description: String(e) });
		}
	}

	onMount(refresh);

	async function importConfig(contents: string) {
		if (!contents.trim()) return;
		busy = true;
		result = undefined;
		try {
			contexts = await nativeContexts.import(contents);
			// A new kubeconfig is a new set of contexts, not a switch between
			// known ones: the catalog the header reads has to be re-read whole.
			await app.reloadContexts();
			current = await nativeContexts.current();
			pasted = '';
			toast.success(
				`Kubeconfig imported — ${contexts.length} context${contexts.length > 1 ? 's' : ''}`
			);
			await test();
		} catch (e) {
			toast.error('Unusable kubeconfig', { description: String(e) });
		} finally {
			busy = false;
		}
	}

	async function pickFile(event: Event) {
		const file = (event.currentTarget as HTMLInputElement).files?.[0];
		if (file) await importConfig(await file.text());
		if (fileInput) fileInput.value = '';
	}

	/**
	 * Through the AppState and not straight to Rust.
	 *
	 * `nativeContexts.use` would switch the client underneath while the rest of
	 * the application kept the previous cluster's type index, namespaces and
	 * permissions — and the header would keep showing the context we just left.
	 */
	async function use(name: string) {
		busy = true;
		try {
			await app.setContext(name);
			current = name;
			result = undefined;
			await test();
		} catch (e) {
			toast.error('Cannot switch context', {
				description: e instanceof Error ? e.message : String(e)
			});
		} finally {
			busy = false;
		}
	}

	/**
	 * Discovery as the probe: it is the first call the app makes anyway, so if
	 * it succeeds the application works, and if it fails the message is the real
	 * one rather than a synthetic ping's.
	 */
	/**
	 * Bounded on this side as well as in Rust.
	 *
	 * A test that never returns says nothing at all — and "unreachable" is the
	 * single most likely answer on a phone, so it has to be the one that comes
	 * back fastest. The native client already caps the connect; this cap covers
	 * everything after it.
	 */
	const TEST_TIMEOUT_MS = 15_000;

	async function test() {
		testing = true;
		result = undefined;
		try {
			const index = await Promise.race([
				transport.discovery(),
				new Promise<never>((_, reject) =>
					setTimeout(() => reject(new Error('timed out')), TEST_TIMEOUT_MS)
				)
			]);
			result = { ok: true, message: `${index.all.length} resource types reachable` };
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			result = {
				ok: false,
				message:
					message === 'timed out'
						? `No answer from ${active?.server ?? 'the cluster'} after ${TEST_TIMEOUT_MS / 1000}s.`
						: message
			};
		} finally {
			testing = false;
		}
	}

	async function forget() {
		confirmForget = false;
		await nativeContexts.forget();
		result = undefined;
		await app.reloadContexts();
		await refresh();
		toast.success('Kubeconfig forgotten');
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title class="text-sm">Cluster</Card.Title>
		<Card.Description>
			The native application talks to the apiserver directly. It needs a kubeconfig, and a network
			route to the address below.
		</Card.Description>
	</Card.Header>

	<Card.Content class="flex flex-col gap-4">
		{#if contexts.length}
			<div class="flex flex-col gap-2">
				{#each contexts as context (context.name)}
					<button
						type="button"
						disabled={busy}
						onclick={() => use(context.name)}
						class="flex items-center gap-2 rounded-md border p-2.5 text-left hover:bg-accent disabled:opacity-60"
					>
						<div class="min-w-0 flex-1">
							<div class="flex items-center gap-1.5">
								<span class="truncate text-sm font-medium">{context.name}</span>
								{#if context.name === current}
									<Badge variant="secondary" class="shrink-0">active</Badge>
								{/if}
							</div>
							<p class="truncate font-mono text-[0.6875rem] text-muted-foreground">
								{context.server ?? context.cluster}
							</p>
						</div>
						{#if context.name === current}
							<CheckIcon class="size-4 shrink-0 text-primary" />
						{/if}
					</button>
				{/each}
			</div>

			<div class="flex flex-wrap items-center gap-2">
				<Button size="sm" variant="outline" disabled={testing} onclick={test}>
					{#if testing}<Spinner data-icon="inline-start" />{:else}<PlugIcon
							data-icon="inline-start"
						/>{/if}
					Test connection
				</Button>
				<Button size="sm" variant="ghost" onclick={() => (confirmForget = true)}>Forget</Button>
			</div>

			{#if result}
				<p class={['text-xs', result.ok ? 'text-success' : 'text-destructive']}>
					{result.message}
				</p>
				{#if !result.ok && isPrivate}
					<p class="text-xs text-muted-foreground">
						{active?.server} is a private address. It only answers from inside that network — on mobile
						data you need the VPN up.
					</p>
				{/if}
			{/if}
		{:else}
			<p class="text-xs text-muted-foreground">
				No cluster yet. Scan a pairing code, or import a kubeconfig.
			</p>
		{/if}

		<Button size="sm" disabled={pairing} onclick={() => (scanning = true)}>
			<ScanIcon data-icon="inline-start" />
			Scan a pairing code
		</Button>

		<Field.FieldGroup>
			<Field.Field>
				<Field.FieldLabel for="pair-host">Or type the address and the code</Field.FieldLabel>
				<Input
					id="pair-host"
					bind:value={pairHost}
					placeholder="guaita.example.com"
					autocapitalize="off"
					spellcheck="false"
					inputmode="url"
				/>
				<Input
					id="pair-code"
					bind:value={pairCode}
					aria-label="Pairing code"
					placeholder="ABC-DEF-GHJ"
					autocapitalize="characters"
					spellcheck="false"
					class="font-mono tracking-widest"
				/>
				<Field.FieldDescription>
					Open Settings in the web application to get a code. It is valid once, for ninety seconds.
				</Field.FieldDescription>
			</Field.Field>
		</Field.FieldGroup>

		<Button
			size="sm"
			variant="outline"
			disabled={pairing || !pairHost.trim() || !pairCode.trim()}
			onclick={pair}
		>
			{#if pairing}<Spinner data-icon="inline-start" />{/if}
			Pair
		</Button>

		{#if paired?.user}
			<p class="text-xs text-muted-foreground">
				Paired as <span class="font-bold break-all text-foreground">{paired.user}</span>, with the
				groups
				<span class="font-bold break-all text-foreground">
					{paired.groups.join(', ') || 'none'}
				</span>.
				{#if paired.leftOut.length}
					Left out, this phone may not borrow them: {paired.leftOut.join(', ')}.
				{/if}
			</p>
		{/if}

		<Separator />

		<Field.FieldGroup>
			<Field.Field>
				<Field.FieldLabel for="kubeconfig">Import a kubeconfig</Field.FieldLabel>
				<Textarea
					id="kubeconfig"
					bind:value={pasted}
					rows={4}
					placeholder="apiVersion: v1&#10;clusters: …"
					autocapitalize="off"
					spellcheck="false"
					class="font-mono text-xs"
				/>
				<Field.FieldDescription>
					Stored in the application's private directory, which the OS encrypts at rest.
				</Field.FieldDescription>
			</Field.Field>
		</Field.FieldGroup>

		<div class="flex flex-wrap gap-2">
			<Button size="sm" disabled={busy || !pasted.trim()} onclick={() => importConfig(pasted)}>
				{#if busy}<Spinner data-icon="inline-start" />{/if}
				Import
			</Button>
			<Button size="sm" variant="outline" onclick={() => fileInput?.click()}>Choose a file…</Button>
			<input
				bind:this={fileInput}
				type="file"
				accept=".yaml,.yml,.conf,.json,text/*"
				onchange={pickFile}
				class="hidden"
			/>
		</div>
	</Card.Content>
</Card.Root>

<ScanPairing bind:open={scanning} onread={scanned} />

<AlertDialog.Root bind:open={confirmForget}>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>Forget this kubeconfig?</AlertDialog.Title>
			<AlertDialog.Description>
				The stored copy is deleted. You will need to import it again to reconnect.
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
			<Button variant="destructive" onclick={forget}>Forget</Button>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
