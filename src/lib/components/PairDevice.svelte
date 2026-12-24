<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { HandsetIdentity } from '$lib/server/handset';
	import { pairingLink } from '$lib/pairing-link';
	import PairingQr from '$lib/components/PairingQr.svelte';
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Spinner } from '$lib/components/ui/spinner';
	import SmartphoneIcon from '@lucide/svelte/icons/smartphone';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';

	/**
	 * Pairs a handset without showing it a credential.
	 *
	 * What is on screen is a nine-character one-time code, not the kubeconfig:
	 * rendering a cluster credential would make every photograph of the screen a
	 * compromise. The phone redeems the code over TLS instead.
	 *
	 * The QR says the same two things as the text beside it, the address and the
	 * code, and nothing more: it spares the typing, it does not carry a credential.
	 */

	let code = $state<string | undefined>(undefined);
	let handset = $state<HandsetIdentity | undefined>(undefined);
	let problem = $state<string | undefined>(undefined);
	let busy = $state(false);
	let remaining = $state(0);

	let timer: ReturnType<typeof setInterval> | undefined;
	onDestroy(() => clearInterval(timer));

	async function start() {
		busy = true;
		code = undefined;
		problem = undefined;
		clearInterval(timer);
		try {
			const res = await fetch('/api/pair', { method: 'POST' });
			if (!res.ok) {
				const body = await res.json().catch(() => ({ message: res.statusText }));
				throw new Error(body.message ?? res.statusText);
			}
			const pairing = (await res.json()) as {
				code: string;
				expiresAt: number;
				handset: HandsetIdentity;
			};
			code = pairing.code;
			handset = pairing.handset;

			const tick = () => {
				remaining = Math.max(0, Math.ceil((pairing.expiresAt - Date.now()) / 1000));
				if (remaining > 0) return;
				clearInterval(timer);
				code = undefined;
			};
			tick();
			timer = setInterval(tick, 250);
		} catch (e) {
			// On the page and not in a toast: the text names what to change in the
			// cluster, and it has to survive long enough to be copied.
			problem = e instanceof Error ? e.message : String(e);
		} finally {
			busy = false;
		}
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title class="text-sm">Pair a phone</Card.Title>
		<Card.Description>
			Generates a one-time code the native application exchanges for its own credential. The code is
			valid once, for ninety seconds.
		</Card.Description>
	</Card.Header>

	<Card.Content class="flex flex-col gap-3">
		{#if problem}
			<div role="alert" class="flex items-start gap-2 border border-destructive/60 p-3 text-xs">
				<TriangleAlertIcon class="mt-0.5 size-4 shrink-0 text-destructive" />
				<div class="min-w-0">
					<p class="text-sm font-semibold text-destructive">No phone can be paired</p>
					<p class="break-words">{problem}</p>
				</div>
			</div>
		{/if}

		{#if code && handset}
			<p class="text-xs text-muted-foreground">
				In the application: settings, cluster, scan this code. Or type the address and the code.
			</p>
			<div class="flex flex-wrap items-center gap-x-6 gap-y-3">
				<PairingQr
					text={pairingLink({ host: location.host, code })}
					label="QR code of the address and the pairing code"
				/>
				<dl class="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1">
					<dt class="text-xs text-muted-foreground">address</dt>
					<dd class="text-sm font-bold break-all">{location.host}</dd>
					<dt class="text-xs text-muted-foreground">code</dt>
					<dd class="text-xl font-bold tracking-widest text-primary">{code}</dd>
					<dt class="text-xs text-muted-foreground">expires</dt>
					<dd class="text-sm">in {remaining}s</dd>
				</dl>
			</div>

			<!-- Who the phone will be, before it is: the only place where a group
			     left out can still be put right. -->
			<div class="flex flex-col gap-1 border-t border-dashed border-rule pt-3 text-xs">
				{#if handset.user}
					<p>
						<span class="text-muted-foreground">the phone acts as</span>
						<span class="font-bold break-all">{handset.user}</span>
					</p>
					<p>
						<span class="text-muted-foreground">with the groups</span>
						<span class="font-bold break-all">{handset.groups.join(', ') || 'none'}</span>
					</p>
				{:else}
					<p class="text-muted-foreground">
						Impersonation is off: the phone uses the rights of its own account.
					</p>
				{/if}
				{#if handset.leftOut.length}
					<p class="text-muted-foreground">
						left out, its account may not borrow them:
						<span class="break-all text-foreground">{handset.leftOut.join(', ')}</span>
					</p>
				{/if}
				{#if !handset.readsPods}
					<p class="text-warning">
						<span class="font-bold">This identity cannot list pods in the cluster.</span>
						The application will open on a refusal until a role is bound to it.
					</p>
				{/if}
			</div>
		{/if}

		<Button
			size="sm"
			variant={code ? 'ghost' : 'outline'}
			disabled={busy}
			onclick={start}
			class="self-start"
		>
			{#if busy}<Spinner data-icon="inline-start" />{:else}<SmartphoneIcon
					data-icon="inline-start"
				/>{/if}
			{code ? 'New code' : 'Generate a pairing code'}
		</Button>
	</Card.Content>
</Card.Root>
