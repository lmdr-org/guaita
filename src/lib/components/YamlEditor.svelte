<script lang="ts">
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { getAppState } from '$lib/stores/context';
	import { getTransport } from '$lib/transport';
	import { editableYaml, hasEdits, InvalidEdit, parseEdited } from '$lib/kube/edit';
	import { KubeError, type GVR, type KubeObject } from '$lib/kube/types';
	import * as AlertDialog from '$lib/components/ui/alert-dialog';
	import * as Alert from '$lib/components/ui/alert';
	import { Button } from '$lib/components/ui/button';
	import { Spinner } from '$lib/components/ui/spinner';
	import SaveIcon from '@lucide/svelte/icons/save';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';
	import Undo2Icon from '@lucide/svelte/icons/undo-2';
	import XIcon from '@lucide/svelte/icons/x';

	type Props = {
		object: KubeObject;
		gvr: GVR;
		/** Saved successfully: the page re-reads and leaves edit mode. */
		onsaved: () => void;
		oncancel: () => void;
	};
	let { object, gvr, onsaved, oncancel }: Props = $props();

	const app = getAppState();
	const transport = getTransport();

	let host = $state<HTMLDivElement | undefined>(undefined);
	let view = $state<import('@codemirror/view').EditorView | undefined>(undefined);
	let ready = $state(false);
	let saving = $state(false);
	let problem = $state<string | undefined>(undefined);
	let confirmDiscard = $state(false);

	/**
	 * The buffer's starting point, captured once.
	 *
	 * `untrack` says so on purpose: the object prop is replaced on every reload
	 * of the page, and re-deriving from it would wipe whatever was being typed
	 * the moment something else refreshed the view. It is also what the save
	 * compares against, so it has to be the version the user actually saw.
	 */
	const original = untrack(() => object);
	const initial = editableYaml(original);

	const text = () => view?.state.doc.toString() ?? initial;

	/**
	 * CodeMirror is loaded on demand, like xterm.
	 *
	 * Most visits to a YAML tab are reads, and the editor is worth about a
	 * third of the initial bundle. Pulling it in only when someone asks to edit
	 * keeps the dashboard's first paint where it is.
	 */
	$effect(() => {
		const element = host;
		if (!element) return;

		let disposed = false;

		void (async () => {
			const [
				{ EditorView, keymap, lineNumbers, highlightActiveLine },
				{ EditorState },
				commands,
				language,
				yaml,
				highlight
			] = await Promise.all([
				import('@codemirror/view'),
				import('@codemirror/state'),
				import('@codemirror/commands'),
				import('@codemirror/language'),
				import('@codemirror/lang-yaml'),
				import('@lezer/highlight')
			]);
			if (disposed) return;

			const t = highlight.tags;

			// Colours as CSS variables rather than literals: the same style then
			// serves both themes, and follows a switch without rebuilding the
			// editor. `--chart-*` are the palette the rest of the application
			// already uses for data.
			const style = language.HighlightStyle.define([
				{ tag: [t.definition(t.propertyName), t.propertyName], color: 'var(--color-chart-2)' },
				{ tag: [t.string, t.special(t.string)], color: 'var(--color-foreground)' },
				{ tag: [t.number, t.bool, t.null, t.atom], color: 'var(--color-chart-4)' },
				{
					tag: [t.comment, t.lineComment],
					color: 'var(--color-muted-foreground)',
					fontStyle: 'italic'
				},
				{ tag: [t.keyword, t.meta], color: 'var(--color-chart-3)' },
				{ tag: t.invalid, color: 'var(--color-destructive)' }
			]);

			const appearance = EditorView.theme({
				'&': {
					backgroundColor: 'transparent',
					color: 'var(--color-foreground)',
					height: '100%'
				},
				'&.cm-focused': { outline: 'none' },
				'.cm-scroller': { fontFamily: 'inherit', lineHeight: '1.6' },
				'.cm-gutters': {
					backgroundColor: 'transparent',
					color: 'var(--color-muted-foreground)',
					border: 'none'
				},
				'.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--color-muted)' },
				'.cm-cursor': { borderLeftColor: 'var(--color-foreground)' },
				'.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
					backgroundColor: 'var(--color-accent)'
				}
			});

			view = new EditorView({
				parent: element,
				state: EditorState.create({
					doc: initial,
					extensions: [
						lineNumbers(),
						highlightActiveLine(),
						commands.history(),
						language.indentOnInput(),
						language.bracketMatching(),
						yaml.yaml(),
						language.syntaxHighlighting(style),
						// Indispensable on a phone: a 140-character annotation would
						// otherwise need a horizontal scroll to be read at all.
						EditorView.lineWrapping,
						appearance,
						// `indentWithTab` last so it wins: inside an editor, Tab
						// indents. It costs keyboard users the ability to tab out,
						// which Escape-then-Tab gives back.
						keymap.of([
							...commands.defaultKeymap,
							...commands.historyKeymap,
							commands.indentWithTab
						]),
						// A save that silently fails validation is worse than no
						// validation: clear the stale complaint as soon as anything
						// is typed.
						EditorView.updateListener.of((update: { docChanged: boolean }) => {
							if (update.docChanged) problem = undefined;
						})
					]
				})
			});
			ready = true;
			view.focus();
		})();

		return () => {
			disposed = true;
			view?.destroy();
			view = undefined;
			ready = false;
		};
	});

	// CodeMirror measures the character cell itself; the font has to reach it
	// through the DOM, which is why it is set on the host rather than passed in.
	//
	// The theme needs no equivalent: every colour above is a CSS variable, so a
	// light/dark switch repaints the editor with no code involved.
	const fontStyle = $derived(
		`font-size: ${app.fonts.yaml.size}px; font-family: ${app.fonts.yaml.family};`
	);

	function revert() {
		if (!view) return;
		view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: initial } });
		problem = undefined;
	}

	function cancel() {
		if (hasEdits(text(), original)) confirmDiscard = true;
		else oncancel();
	}

	async function save() {
		let edited: KubeObject;
		try {
			edited = parseEdited(text(), original);
		} catch (e) {
			problem =
				e instanceof InvalidEdit && e.line ? `Line ${e.line}: ${e.message}` : (e as Error).message;
			return;
		}

		saving = true;
		problem = undefined;
		try {
			await transport.update(gvr, edited);
			toast.success(`${original.metadata.name} saved`);
			onsaved();
		} catch (e) {
			// A 409 on a PUT means the object moved under us — someone else wrote,
			// or a controller did. Overwriting would discard their change without
			// either of us knowing, so the only honest offer is to start again
			// from the current state.
			//
			// Matched on the code and not on `ApplyConflict`: that class is built
			// for every 409 the apiserver labels Conflict, and here the cause is a
			// stale resourceVersion rather than a field-ownership dispute. Its
			// `fields` and `managers` would be empty and its name misleading.
			if (e instanceof KubeError && e.code === 409) {
				problem =
					'This object changed in the cluster while you were editing it. ' +
					'Reload to start from the current version — saving now would discard that change.';
			} else {
				problem = e instanceof Error ? e.message : String(e);
			}
		} finally {
			saving = false;
		}
	}
</script>

<div class="flex min-h-0 flex-1 flex-col gap-2">
	<div class="flex shrink-0 flex-wrap items-center gap-2">
		<Button size="sm" disabled={!ready || saving} onclick={save}>
			{#if saving}<Spinner data-icon="inline-start" />{:else}<SaveIcon
					data-icon="inline-start"
				/>{/if}
			Save
		</Button>
		<Button size="sm" variant="outline" disabled={!ready || saving} onclick={revert}>
			<Undo2Icon data-icon="inline-start" />
			Revert
		</Button>
		<Button size="sm" variant="ghost" disabled={saving} onclick={cancel}>
			<XIcon data-icon="inline-start" />
			Cancel
		</Button>
	</div>

	{#if problem}
		<Alert.Root variant="destructive" class="shrink-0">
			<TriangleAlertIcon />
			<Alert.Title>Not saved</Alert.Title>
			<Alert.Description>{problem}</Alert.Description>
		</Alert.Root>
	{/if}

	<!-- `min-h-0` and a bounded parent: CodeMirror sizes its own scroller, and
	     without a definite height it grows to the length of the document and the
	     page scrolls instead of the editor. -->
	<div
		bind:this={host}
		style={fontStyle}
		class="min-h-0 flex-1 overflow-hidden rounded-md border bg-muted/40"
	></div>
</div>

<AlertDialog.Root bind:open={confirmDiscard}>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>Discard your changes?</AlertDialog.Title>
			<AlertDialog.Description>
				The buffer differs from what is in the cluster. Nothing has been sent yet.
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>Keep editing</AlertDialog.Cancel>
			<Button
				variant="destructive"
				onclick={() => {
					confirmDiscard = false;
					oncancel();
				}}
			>
				Discard
			</Button>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
