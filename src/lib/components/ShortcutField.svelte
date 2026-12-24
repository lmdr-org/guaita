<script lang="ts">
	import { DEFAULT_TOOLBOX_SHORTCUT, format, fromEvent } from '$lib/shortcut';
	import { getAppState } from '$lib/stores/context';
	import * as Field from '$lib/components/ui/field';
	import { Button } from '$lib/components/ui/button';

	const app = getAppState();
	let recording = $state(false);

	/**
	 * Recorded, not typed.
	 *
	 * Asking someone to write `Ctrl+*` means agreeing on a spelling, and the
	 * spelling differs by layout — `*` is unshifted on a numeric pad and shifted
	 * on AZERTY. Capturing the keystroke removes the question: whatever was
	 * pressed is what gets stored.
	 */
	function capture(event: KeyboardEvent) {
		if (!recording) return;
		event.preventDefault();
		event.stopPropagation();

		if (event.key === 'Escape') {
			recording = false;
			return;
		}

		const shortcut = fromEvent(event);
		// A modifier on its own is not a shortcut: keep listening.
		if (!shortcut) return;

		app.setToolboxShortcut(shortcut);
		recording = false;
	}
</script>

<svelte:window on:keydown={capture} />

<Field.FieldGroup>
	<Field.Field>
		<Field.FieldLabel>Shortcut</Field.FieldLabel>
		<div class="flex items-center gap-2">
			<span
				class="inline-flex min-w-28 justify-center rounded-md border bg-muted px-2.5 py-1.5 font-mono text-sm"
			>
				{recording ? 'Press a key…' : format(app.toolboxShortcut)}
			</span>
			<Button
				size="sm"
				variant={recording ? 'secondary' : 'outline'}
				onclick={() => (recording = !recording)}
			>
				{recording ? 'Cancel' : 'Change'}
			</Button>
			<Button
				size="sm"
				variant="ghost"
				onclick={() => app.setToolboxShortcut(DEFAULT_TOOLBOX_SHORTCUT)}
			>
				Reset
			</Button>
		</div>
		<Field.FieldDescription>Desktop only. Escape cancels while recording.</Field.FieldDescription>
	</Field.Field>
</Field.FieldGroup>
