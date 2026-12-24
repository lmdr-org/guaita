<script lang="ts">
	import type { ToolboxConfig } from '$lib/kube/transport';
	import { getAppState } from '$lib/stores/context';
	import { getTransport } from '$lib/transport';
	import { gvrOf } from '$lib/kube/discovery';
	import type { ListResult } from '$lib/kube/types';
	import * as Field from '$lib/components/ui/field';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Spinner } from '$lib/components/ui/spinner';
	import CheckIcon from '@lucide/svelte/icons/check';
	import SearchIcon from '@lucide/svelte/icons/search';

	/**
	 * Where the toolbox is, told to the client.
	 *
	 * The web build reads this from the server's environment. The native build
	 * has no server to read — it reaches the apiserver directly — so it has to
	 * be told here, and the same form doubles as an override on the web.
	 */

	const app = getAppState();
	const transport = getTransport();

	const server = $derived(app.session?.toolbox ?? null);
	const current = $derived(app.toolbox);

	let namespace = $state('');
	let selector = $state('');
	let container = $state('');
	let shell = $state('/bin/bash');
	let seeded = false;
	let checking = $state(false);
	let result = $state<{ ok: boolean; message: string } | undefined>(undefined);

	$effect(() => {
		if (seeded || !current) return;
		seeded = true;
		namespace = current.namespace;
		selector = current.selector;
		container = current.container ?? '';
		shell = current.shell;
	});

	const draft = $derived<ToolboxConfig>({
		namespace: namespace.trim(),
		selector: selector.trim(),
		container: container.trim() || undefined,
		shell: shell.trim() || '/bin/sh'
	});
	const complete = $derived(!!draft.namespace && !!draft.selector);

	/** Resolves the selector, so a typo is caught here rather than on the tab. */
	async function check() {
		const resource = app.discovery?.byKey['/v1/pods'];
		if (!resource || !complete) return;

		checking = true;
		result = undefined;
		try {
			const list = (await transport.list(gvrOf(resource), {
				format: 'object',
				namespace: draft.namespace,
				labelSelector: draft.selector,
				limit: 10
			})) as ListResult;

			const running = list.items.filter((p) => p.status?.phase === 'Running');
			result = running.length
				? { ok: true, message: `${running[0].metadata.name}` }
				: { ok: false, message: `No running pod matches, in ${draft.namespace}.` };
		} catch (e) {
			result = { ok: false, message: e instanceof Error ? e.message : String(e) };
		} finally {
			checking = false;
		}
	}
</script>

<div class="flex flex-col gap-3">
	<Field.FieldGroup>
		<Field.Field>
			<Field.FieldLabel for="tb-namespace">Namespace</Field.FieldLabel>
			<Input
				id="tb-namespace"
				bind:value={namespace}
				placeholder="guaita"
				autocapitalize="off"
				spellcheck="false"
			/>
		</Field.Field>
		<Field.Field>
			<Field.FieldLabel for="tb-selector">Label selector</Field.FieldLabel>
			<Input
				id="tb-selector"
				bind:value={selector}
				placeholder="app.kubernetes.io/name=guaita-toolbox"
				autocapitalize="off"
				spellcheck="false"
				class="font-mono text-xs"
			/>
			<Field.FieldDescription>
				A label, not a name: the pod's name carries a hash that changes on every rollout.
			</Field.FieldDescription>
		</Field.Field>
		<Field.Field>
			<Field.FieldLabel for="tb-container">Container</Field.FieldLabel>
			<Input
				id="tb-container"
				bind:value={container}
				placeholder="toolbox"
				autocapitalize="off"
				spellcheck="false"
			/>
		</Field.Field>
		<Field.Field>
			<Field.FieldLabel for="tb-shell">Shell</Field.FieldLabel>
			<Input
				id="tb-shell"
				bind:value={shell}
				placeholder="/bin/bash"
				autocapitalize="off"
				spellcheck="false"
			/>
		</Field.Field>
	</Field.FieldGroup>

	{#if result}
		<p class={['text-xs', result.ok ? 'text-success' : 'text-destructive']}>
			{result.ok ? `Resolves to ${result.message}` : result.message}
		</p>
	{/if}

	<div class="flex flex-wrap gap-2">
		<Button size="sm" disabled={!complete} onclick={() => app.setToolbox(draft)}>
			<CheckIcon data-icon="inline-start" />
			Save
		</Button>
		<Button size="sm" variant="outline" disabled={!complete || checking} onclick={check}>
			{#if checking}<Spinner data-icon="inline-start" />{:else}<SearchIcon
					data-icon="inline-start"
				/>{/if}
			Test
		</Button>
		{#if app.toolboxOverride}
			<Button size="sm" variant="ghost" onclick={() => app.setToolbox(null)}>
				{server ? 'Use the server’s' : 'Clear'}
			</Button>
		{/if}
	</div>
</div>
