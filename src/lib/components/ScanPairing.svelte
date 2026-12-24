<script lang="ts">
	import { untrack } from 'svelte';
	import { readPairingLink, type PairingLink } from '$lib/pairing-link';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Button } from '$lib/components/ui/button';
	import { Spinner } from '$lib/components/ui/spinner';
	import CameraOffIcon from '@lucide/svelte/icons/camera-off';
	import ImageIcon from '@lucide/svelte/icons/image';

	/**
	 * Scans the pairing code the web application shows.
	 *
	 * The camera is asked for when this opens and released when it closes. A
	 * refusal is not a dead end: a photograph of the screen reads as well, and
	 * the address and the code can still be typed behind this dialog.
	 */
	let {
		open = $bindable(false),
		onread
	}: { open?: boolean; onread: (pairing: PairingLink) => void } = $props();

	type Camera = 'waiting' | 'live' | 'refused' | 'missing';
	let camera = $state<Camera>('waiting');
	let notice = $state('');
	let video = $state<HTMLVideoElement | null>(null);
	let stream = $state.raw<MediaStream | null>(null);
	let picture = $state<HTMLInputElement | null>(null);

	/** Which opening a permission answer belongs to: one may come after closing. */
	let opening = 0;

	$effect(() => {
		if (!open) return;
		untrack(() => void start());
		return () => untrack(stop);
	});

	$effect(() => {
		if (!video || !stream) return;
		const element = video;
		element.srcObject = stream;
		void element.play().catch(() => {});

		// A few readings a second are plenty for a still code, and leave the
		// preview smooth.
		const canvas = document.createElement('canvas');
		let timer: ReturnType<typeof setInterval> | undefined;
		let over = false;
		void import('$lib/qr').then(({ readFrame }) => {
			if (over) return;
			timer = setInterval(() => {
				const text = readFrame(element, canvas);
				if (text) take(text, 'This code is not a Guaita pairing.');
			}, 180);
		});
		return () => {
			over = true;
			clearInterval(timer);
		};
	});

	async function start() {
		const mine = ++opening;
		notice = '';
		camera = 'waiting';
		if (!navigator.mediaDevices?.getUserMedia) {
			camera = 'missing';
			return;
		}
		try {
			const opened = await navigator.mediaDevices.getUserMedia({
				video: { facingMode: { ideal: 'environment' } },
				audio: false
			});
			if (mine !== opening) {
				for (const track of opened.getTracks()) track.stop();
				return;
			}
			stream = opened;
			camera = 'live';
		} catch (e) {
			if (mine !== opening) return;
			const name = (e as DOMException)?.name;
			camera = name === 'NotAllowedError' || name === 'SecurityError' ? 'refused' : 'missing';
		}
	}

	function stop() {
		opening++;
		for (const track of stream?.getTracks() ?? []) track.stop();
		stream = null;
	}

	function take(text: string | undefined, otherwise: string) {
		const pairing = text ? readPairingLink(text) : undefined;
		if (!pairing) {
			notice = otherwise;
			return;
		}
		open = false;
		onread(pairing);
	}

	async function pickPicture(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		notice = '';
		const { readPicture } = await import('$lib/qr');
		take(await readPicture(file), 'No pairing code found in this picture.');
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="max-w-sm gap-4">
		<Dialog.Header>
			<Dialog.Title>Scan the pairing code</Dialog.Title>
			<Dialog.Description class="text-xs">
				In the web application: Settings, then Pair a phone.
			</Dialog.Description>
		</Dialog.Header>

		<div
			class="relative grid aspect-square w-full place-items-center overflow-hidden border border-rule bg-background"
		>
			{#if camera === 'live'}
				<!-- svelte-ignore a11y_media_has_caption -->
				<video
					bind:this={video}
					playsinline
					muted
					aria-label="What the camera sees"
					class="size-full object-cover"
				></video>
				<!-- Four corners and not a frame: they say where to hold the code
				     without hiding any of it. -->
				{#each ['top-[14%] left-[14%] border-t-2 border-l-2', 'top-[14%] right-[14%] border-t-2 border-r-2', 'bottom-[14%] left-[14%] border-b-2 border-l-2', 'right-[14%] bottom-[14%] border-r-2 border-b-2'] as corner (corner)}
					<span
						class={[
							'pointer-events-none absolute size-7 border-white mix-blend-difference',
							corner
						]}
					></span>
				{/each}
			{:else if camera === 'waiting'}
				<p class="flex items-center gap-2 p-4 text-xs text-muted-foreground">
					<Spinner /> Waiting for the camera
				</p>
			{:else}
				<div class="flex max-w-64 flex-col items-center gap-3 p-4 text-center text-xs">
					<CameraOffIcon class="size-5 text-muted-foreground" />
					{#if camera === 'refused'}
						<p>
							The camera is not allowed. Allow it for Guaita in the system settings, or choose a
							picture of the code.
						</p>
					{:else}
						<p>No camera answers here. Choose a picture of the code instead.</p>
					{/if}
					<Button size="sm" variant="outline" onclick={start}>Try again</Button>
				</div>
			{/if}
		</div>

		{#if notice}
			<p role="alert" class="text-xs text-destructive">{notice}</p>
		{/if}

		<Button variant="outline" onclick={() => picture?.click()}>
			<ImageIcon data-icon="inline-start" />
			Choose a picture…
		</Button>
		<input
			bind:this={picture}
			type="file"
			accept="image/*"
			onchange={pickPicture}
			class="hidden"
			aria-label="Picture of the pairing code"
		/>
	</Dialog.Content>
</Dialog.Root>
