<script lang="ts">
	import type { KubeObject } from '$lib/kube/types';
	import { keyboard } from '$lib/keyboard.svelte';
	import { untrack } from 'svelte';
	import { getAppState } from '$lib/stores/context';
	import { isNative } from '$lib/transport';
	import { media } from '$lib/media.svelte';
	import { Button } from '$lib/components/ui/button';
	import * as Select from '$lib/components/ui/select';
	import * as Alert from '$lib/components/ui/alert';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';
	import MaximizeIcon from '@lucide/svelte/icons/maximize';
	import MinimizeIcon from '@lucide/svelte/icons/minimize';
	import PictureInPictureIcon from '@lucide/svelte/icons/picture-in-picture-2';
	import { theme } from '$lib/theme.svelte';

	type Props = {
		pod: KubeObject;
		/** Preselects a container and a shell — the toolbox knows both. */
		container?: string;
		shell?: string;
		/** False inside the separate window, which is already one. */
		detachable?: boolean;
	};
	let {
		pod,
		container: initialContainer,
		shell: initialShell,
		detachable = true
	}: Props = $props();

	const containers = $derived(
		((pod.spec?.containers ?? []) as Array<{ name: string }>).map((c) => c.name)
	);

	let container = $state('');
	let shell = $state('/bin/sh');
	let host = $state<HTMLDivElement | undefined>(undefined);
	let status = $state<'idle' | 'connecting' | 'open' | 'closed' | 'error'>('idle');
	let error = $state<string | undefined>(undefined);
	let generation = $state(0);
	const app = getAppState();

	let root = $state<HTMLDivElement | undefined>(undefined);
	let fullscreen = $state(false);

	/**
	 * Fullscreen promotes the terminal, not the page.
	 *
	 * Fullscreening the document would carry the header and the navigation along
	 * — a bigger window showing the same proportion of shell. Promoting this
	 * container leaves exactly the terminal and its key bar, which is the point.
	 *
	 * The state is ours and the CSS overlay does the work; the Fullscreen API is
	 * asked for on top, best effort. Tauri's Android WebView does not implement
	 * `onShowCustomView`, so `requestFullscreen()` there has nothing to attach
	 * to and fails silently — which is exactly how this button came to do
	 * nothing on the phone. An overlay works everywhere; the API, where it
	 * exists, additionally hides the browser's own chrome.
	 */
	$effect(() => {
		// Escape and F11 leave the API without telling us. Follow it out, so the
		// overlay does not linger over a window that is no longer fullscreen.
		const sync = () => {
			if (fullscreen && !document.fullscreenElement) fullscreen = false;
		};
		document.addEventListener('fullscreenchange', sync);
		return () => document.removeEventListener('fullscreenchange', sync);
	});

	async function toggleFullscreen() {
		if (fullscreen) {
			fullscreen = false;
			if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
			return;
		}

		fullscreen = true;
		await root?.requestFullscreen?.().catch(() => undefined);
	}

	/** The same session, in a window with no browser chrome around it. */
	const windowHref = $derived.by(() => {
		const search = new URLSearchParams({
			namespace: pod.metadata.namespace ?? '',
			pod: pod.metadata.name,
			shell
		});
		if (container) search.set('container', container);
		return `/shell?${search}`;
	});

	/**
	 * Sticky modifiers, the way Termux does it: tap Ctrl, then a letter.
	 *
	 * A soft keyboard has no Ctrl to hold, so it cannot be a chord — it has to
	 * be a mode that arms itself and fires on the next keystroke. The fixed ^C
	 * and ^D buttons stay because they are worth one tap rather than two, but
	 * they cannot cover ^Z, ^R, ^W and the rest.
	 */
	let ctrlArmed = $state(false);
	let altArmed = $state(false);

	function applyModifiers(data: string): string {
		let out = data;

		if (ctrlArmed && out.length === 1) {
			const code = out.toUpperCase().charCodeAt(0);
			// Control characters are the letter's code with the top bits cleared:
			// ^A is 1, ^Z is 26. Anything outside that range has no control form.
			if (code >= 64 && code < 128) out = String.fromCharCode(code & 0x1f);
			ctrlArmed = false;
		}

		if (altArmed) {
			// Alt is transmitted as an ESC prefix, which is what a terminal has
			// always meant by "Meta".
			out = '\u001b' + out;
			altArmed = false;
		}

		return out;
	}

	// Seeded once, then owned by the selectors above: a caller that knows which
	// container it wants says so, and the user can still change their mind.
	$effect(() => {
		if (!container) container = initialContainer ?? containers[0] ?? '';
	});

	let shellSeeded = false;
	$effect(() => {
		if (shellSeeded || !initialShell) return;
		shellSeeded = true;
		shell = initialShell;
	});

	/**
	 * Resolves once a family can draw text and prompt icons, or after four
	 * seconds. The sample holds one of each, because the bundled font keeps
	 * them in two files: icons measured before theirs lands stay out of line.
	 * A slow link must not keep somebody out of their shell for that.
	 */
	const fontReady = (size: number, family: string) =>
		Promise.race([
			document.fonts?.load(`${size}px ${family}`, 'M\ue0b0').catch(() => undefined),
			new Promise((done) => setTimeout(done, 4000))
		]);

	/**
	 * Channels of the apiserver's stream protocol: the first byte of every frame
	 * says which stream it belongs to.
	 */
	/**
	 * The two colours xterm cannot work out for itself.
	 *
	 * It draws to a canvas and never reads the stylesheet, so the palette has to
	 * be handed over — and handed over again on every theme change, or a light
	 * app keeps a black terminal. Read fresh on each call rather than captured
	 * once: the point is to pick up the values *after* the class on `<html>` has
	 * moved.
	 */
	function terminalTheme() {
		const styles = getComputedStyle(document.documentElement);
		const colour = (name: string, fallback: string) =>
			styles.getPropertyValue(name).trim() || fallback;
		return {
			background: colour('--color-card', '#0a0a0a'),
			foreground: colour('--color-foreground', '#e5e5e5')
		};
	}

	const STDIN = 0;
	const STDOUT = 1;
	const STDERR = 2;
	const STATUS = 3;
	const RESIZE = 4;

	let send = $state<((channel: number, payload: string) => void) | undefined>(undefined);
	let focusTerm = $state<(() => void) | undefined>(undefined);
	let restyle = $state<((size: number, family: string) => void | Promise<void>) | undefined>(
		undefined
	);
	let repaint = $state<(() => void) | undefined>(undefined);

	/**
	 * Follows the theme without dropping the session. Reopening would cost the
	 * scrollback and whatever was half-typed at the prompt — the same reason
	 * `restyle` exists for the font.
	 */
	$effect(() => {
		void theme.resolved;
		repaint?.();
	});

	/**
	 * Applied live rather than by reopening: changing the size mid-session would
	 * otherwise cost the scrollback and whatever was half-typed at the prompt.
	 */
	$effect(() => {
		restyle?.(app.fonts.shell.size, app.fonts.shell.family);
	});

	/**
	 * xterm is loaded on demand.
	 *
	 * It is the heaviest thing in the bundle by a wide margin and most sessions
	 * never open a shell. Importing it here keeps it out of the initial payload,
	 * which on a phone is the difference between a dashboard that opens and one
	 * that waits.
	 */
	$effect(() => {
		// Read synchronously so the effect actually depends on them: everything
		// after the first `await` below is outside the tracking scope, which is
		// exactly why this used to be `onMount` and why Restart did nothing —
		// the block re-rendered, but no new session was ever opened.
		const target = {
			namespace: pod.metadata.namespace ?? '',
			pod: pod.metadata.name,
			container,
			shell,
			// Captured, not tracked: the effect must not reopen the session every
			// time the size changes — `restyle` handles that without losing the
			// scrollback.
			size: untrack(() => app.fonts.shell.size),
			family: untrack(() => app.fonts.shell.family)
		};
		const element = host;
		void generation;

		if (!element) return;

		let disposed = false;
		let socket: WebSocket | undefined;
		let term: import('@xterm/xterm').Terminal | undefined;
		let cleanupResize: (() => void) | undefined;
		let sessionId: string | undefined;
		let stopSession: (() => void) | undefined;

		void (async () => {
			const [{ Terminal }, { FitAddon }] = await Promise.all([
				import('@xterm/xterm'),
				import('@xterm/addon-fit')
			]);
			await import('@xterm/xterm/css/xterm.css');
			if (disposed) return;

			// xterm measures one character cell when it opens, on a canvas that
			// ignores `font-display`. A webfont that lands afterwards leaves every
			// column off by a fraction, so it has to be resident first. Failure is
			// not fatal: the stack falls through to a system monospace.
			await fontReady(target.size, target.family);
			if (disposed) return;

			term = new Terminal({
				cursorBlink: true,
				convertEol: true,
				fontSize: target.size,
				fontFamily: target.family,
				theme: terminalTheme()
			});
			repaint = () => {
				if (term) term.options.theme = terminalTheme();
			};
			const fit = new FitAddon();
			term.loadAddon(fit);
			term.open(element);
			fit.fit();

			const encoder = new TextEncoder();
			const frame = (channel: number, payload: string) => {
				const body = encoder.encode(payload);
				const out = new Uint8Array(body.length + 1);
				out[0] = channel;
				out.set(body, 1);
				return out;
			};

			const search = new URLSearchParams({ namespace: target.namespace, pod: target.pod });
			if (target.container) search.set('container', target.container);
			// `-i` so the shell reads a profile and offers a usable prompt.
			for (const arg of [target.shell, '-i']) search.append('command', arg);

			status = 'connecting';
			let pushSize = () => {};

			// Set before the branch: `pushSize` is reassigned inside each one, and
			// the closure calls whichever version is current.
			restyle = async (size: number, family: string) => {
				if (!term) return;
				await fontReady(size, family);
				if (!term) return;
				term.options.fontSize = size;
				term.options.fontFamily = family;
				pushSize();
			};

			if (isNative()) {
				// Native: kube-rs owns the session and hands back decoded text, so
				// there is no channel framing to do on this side at all.
				const { nativeExec } = await import('$lib/transport/tauri');

				sessionId = await nativeExec.start(
					{
						namespace: target.namespace,
						pod: target.pod,
						container: target.container || undefined,
						command: [target.shell, '-i']
					},
					(f) => {
						if (f.kind === 'data') term?.write(f.text);
						else if (f.kind === 'error') {
							error = f.text;
							status = 'error';
						} else if (!disposed) status = 'closed';
					}
				);

				status = 'open';
				send = (_channel, payload) => {
					if (sessionId) void nativeExec.write(sessionId, payload);
				};
				pushSize = () => {
					if (!term || !sessionId) return;
					fit.fit();
					void nativeExec.resize(sessionId, term.cols, term.rows);
				};
				stopSession = () => {
					if (sessionId) void nativeExec.stop(sessionId);
					sessionId = undefined;
				};
				focusTerm = () => term?.focus();
				pushSize();
				term.focus();
			} else {
				// The exec subresource speaks the channel protocol over a WebSocket,
				// which the transport interface does not model — so this one call
				// builds its own URL, and has to name the cluster itself. Imported
				// here rather than at the top so the native build, which takes the
				// branch above, never pulls the web transport in.
				const { withContext } = await import('./../transport/http');
				if (disposed) return;

				const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
				socket = new WebSocket(`${scheme}://${location.host}/api/exec?${withContext(search)}`, [
					'v5.channel.k8s.io'
				]);
				socket.binaryType = 'arraybuffer';

				send = (channel, payload) => {
					if (socket?.readyState === WebSocket.OPEN) socket.send(frame(channel, payload));
				};

				pushSize = () => {
					if (!term || !socket || socket.readyState !== WebSocket.OPEN) return;
					fit.fit();
					send?.(RESIZE, JSON.stringify({ Width: term.cols, Height: term.rows }));
				};

				focusTerm = () => term?.focus();

				socket.onopen = () => {
					status = 'open';
					pushSize();
					term?.focus();
				};

				socket.onmessage = (event) => {
					const bytes = new Uint8Array(event.data as ArrayBuffer);
					const channel = bytes[0];
					const text = new TextDecoder().decode(bytes.subarray(1));
					if (channel === STDOUT || channel === STDERR) term?.write(text);
					else if (channel === STATUS) {
						try {
							const parsed = JSON.parse(text);
							if (parsed.status === 'Failure') error = parsed.message ?? 'Session refused';
						} catch {
							/* nothing useful arrives here on a clean exit */
						}
					}
				};

				socket.onclose = () => {
					if (!disposed) status = 'closed';
				};
				socket.onerror = () => {
					if (!disposed) {
						status = 'error';
						// A rejected upgrade carries no reason the browser will expose,
						// so name what can actually be checked.
						error ??=
							'Connection refused. The terminal may be disabled, or your RBAC may not allow exec.';
					}
				};
			}

			term.onData((data) => send?.(STDIN, applyModifiers(data)));

			const observer = new ResizeObserver(() => pushSize());
			observer.observe(element);
			cleanupResize = () => observer.disconnect();
		})();

		return () => {
			disposed = true;
			cleanupResize?.();
			stopSession?.();
			socket?.close();
			term?.dispose();
			send = undefined;
			focusTerm = undefined;
			repaint = undefined;
		};
	});

	/** Reconnects with the currently selected container and shell. */
	function reconnect() {
		error = undefined;
		status = 'idle';
		generation++;
	}

	/**
	 * Keys a soft keyboard does not have.
	 *
	 * Without these the terminal is a demo: no Ctrl-C to stop a command, no Tab
	 * to complete a path, no arrows for history. They are the difference between
	 * a shell you can work in and one you can only look at.
	 */
	/**
	 * The key bar exists because a phone's keyboard has no Escape, no Tab, no
	 * arrows. A real keyboard has all three, so the bar is dead weight over a
	 * desktop — and over a handset with something paired to it.
	 *
	 * `keyboard.physical` is inferred rather than announced: a keypress no
	 * on-screen keyboard could have produced is the only evidence available,
	 * and it reverses itself the moment the soft keyboard comes back up.
	 */
	const showAccessories = $derived(!media.desktop && !keyboard.physical);

	/**
	 * Fullscreen hides the header, so the bar's Minimize button is the only way
	 * out that is still on screen. Where the Fullscreen API took, Escape already
	 * works; where only the CSS overlay is up — a Tauri WebView, which has no
	 * `onShowCustomView` — nothing is listening, so this does.
	 */
	function onWindowKeydown(event: KeyboardEvent) {
		if (event.key !== 'Escape' || !fullscreen || document.fullscreenElement) return;
		event.preventDefault();
		void toggleFullscreen();
	}

	const accessories: Array<{ label: string; send: string }> = [
		{ label: 'Esc', send: '\u001b' },
		{ label: 'Tab', send: '\t' },
		{ label: '^C', send: '\u0003' },
		{ label: '^D', send: '\u0004' },
		{ label: '^L', send: '\u000c' },
		{ label: '←', send: '\u001b[D' },
		{ label: '↓', send: '\u001b[B' },
		{ label: '↑', send: '\u001b[A' },
		{ label: '→', send: '\u001b[C' },
		{ label: '|', send: '|' },
		{ label: '/', send: '/' },
		{ label: '-', send: '-' }
	];
</script>

<svelte:window onkeydown={onWindowKeydown} />

<!-- `bg-background`: a fullscreen element is painted on the browser's own
     backdrop, so a transparent container would show black behind the terminal. -->
<div
	bind:this={root}
	class={[
		'flex min-h-0 flex-col gap-2 bg-background',
		// `fixed inset-0` and not the Fullscreen API alone: this is the half that
		// works inside a WebView. `z-50` clears the bottom navigation at `z-30`.
		fullscreen ? 'fixed inset-0 z-50 safe-top' : 'flex-1'
	]}
>
	<!-- Hidden in fullscreen: the point of fullscreen is the terminal and the key
	     bar, not the controls that got you there. -->
	{#if !fullscreen}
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

			<Select.Root type="single" bind:value={shell}>
				<Select.Trigger class="h-8 w-auto shrink-0 text-xs">{shell}</Select.Trigger>
				<Select.Content>
					<Select.Group>
						{#each ['/bin/sh', '/bin/bash', '/bin/ash'] as candidate (candidate)}
							<Select.Item value={candidate}>{candidate}</Select.Item>
						{/each}
					</Select.Group>
				</Select.Content>
			</Select.Root>

			<Button size="sm" variant="outline" class="shrink-0 px-2 text-xs" onclick={reconnect}>
				{status === 'open' ? 'Restart' : 'Connect'}
			</Button>

			<Button
				size="sm"
				variant="outline"
				class="shrink-0 px-2"
				aria-label="Fullscreen"
				onclick={toggleFullscreen}
			>
				<MaximizeIcon class="size-3.5" />
			</Button>

			{#if detachable && media.desktop}
				<Button
					size="sm"
					variant="outline"
					class="shrink-0 px-2"
					aria-label="Open in a separate window"
					onclick={() =>
						window.open(
							windowHref,
							`guaita-shell-${pod.metadata.name}`,
							'popup=yes,width=1000,height=640,menubar=no,toolbar=no,location=no,status=no'
						)}
				>
					<PictureInPictureIcon class="size-3.5" />
				</Button>
			{/if}
		</div>
	{/if}

	{#if error}
		<div class="px-3">
			<Alert.Root variant="destructive">
				<TriangleAlertIcon />
				<Alert.Description class="text-xs">{error}</Alert.Description>
			</Alert.Root>
		</div>
	{/if}

	<div
		bind:this={host}
		class="mx-3 min-h-0 flex-1 overflow-hidden border border-rule bg-card px-2 py-1"
		data-status={status}
	></div>

	<!--
		Termux's bar: floating, and pinned to the top of the keyboard rather than
		to the bottom of the page. A bar that scrolls away with the content is one
		you have to go looking for mid-command, and `bottom: 0` alone would park it
		behind the keyboard — the layout viewport does not shrink when the keyboard
		opens, only the visual one does.

		The placeholder keeps the same height in the flow so the terminal never
		sits under the floating copy.
	-->
	{#if showAccessories}
		<div class="h-11 shrink-0"></div>
	{/if}

	<!-- Rendered for the keys, or for the one button that gets out of fullscreen
	     when the header that would have offered it is hidden. -->
	{#if showAccessories || fullscreen}
		<div
			class={[
				'flex gap-1 overflow-x-auto',
				showAccessories
					? 'fixed inset-x-0 z-30 border-t border-rule bg-background px-3 py-1.5'
					: 'absolute top-2 right-3 z-30'
			]}
			style={showAccessories
				? // With the keyboard up the bar rides on it; with it down it sits above
					// the navigation bar instead of hiding behind it.
					`bottom: ${keyboard.open ? keyboard.inset : 0}px; padding-bottom: ${
						keyboard.open ? '0.375rem' : 'calc(0.375rem + 3.5rem + env(safe-area-inset-bottom))'
					};`
				: undefined}
		>
			{#if showAccessories}
				<!-- The two sticky modifiers come first: they are modes, not keys, and
				     they show their state so an armed Ctrl is never a surprise. -->
				{#each [{ label: 'Ctrl', armed: ctrlArmed }, { label: 'Alt', armed: altArmed }] as mod (mod.label)}
					<Button
						size="sm"
						variant={mod.armed ? 'default' : 'outline'}
						aria-pressed={mod.armed}
						class="h-9 shrink-0 border-b-2 px-2.5 text-xs font-semibold active:translate-y-px active:border-b"
						disabled={status !== 'open'}
						onpointerdown={(e: PointerEvent) => {
							e.preventDefault();
							if (mod.label === 'Ctrl') ctrlArmed = !ctrlArmed;
							else altArmed = !altArmed;
							focusTerm?.();
						}}
					>
						{mod.label}
					</Button>
				{/each}
			{/if}

			{#if fullscreen}
				<!-- The way back. The header that offered fullscreen is hidden while
				     it is on, so without this the only exit is Escape — which works
				     where the Fullscreen API took, and nowhere else. -->
				<Button
					size="sm"
					variant="secondary"
					class="h-8 shrink-0 px-2.5"
					aria-label="Leave fullscreen"
					onpointerdown={(e: PointerEvent) => {
						e.preventDefault();
						void toggleFullscreen();
					}}
				>
					<MinimizeIcon class="size-3.5" />
				</Button>
			{/if}

			{#if showAccessories}
				{#each accessories as key (key.label)}
					<Button
						size="sm"
						variant="outline"
						class="h-9 shrink-0 border-b-2 px-2.5 text-xs font-semibold active:translate-y-px active:border-b"
						disabled={status !== 'open'}
						onpointerdown={(e: PointerEvent) => {
							// The whole point of the bar is to type without losing the
							// keyboard. A button that takes focus dismisses it, so the
							// press is handled here and the default — focus change — is
							// refused.
							e.preventDefault();
							// Through `applyModifiers` too: an armed Ctrl then Tab should
							// send ^I, not Tab, and an armed modifier must be consumed
							// either way rather than lingering into the next keystroke.
							send?.(STDIN, applyModifiers(key.send));
							focusTerm?.();
						}}
					>
						{key.label}
					</Button>
				{/each}
			{/if}
		</div>
	{/if}
</div>
