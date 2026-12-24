<script lang="ts">
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { actionsFor, describeTarget, type Action } from '$lib/kube/actions';
	import type { ApiResource, GVR, KubeObject } from '$lib/kube/types';
	import { ApplyConflict, Forbidden, KubeError } from '$lib/kube/types';
	import { media } from '$lib/media.svelte';
	import { resourceListHref } from '$lib/routes';
	import { getTransport } from '$lib/transport';
	import * as AlertDialog from '$lib/components/ui/alert-dialog';
	import * as Dialog from '$lib/components/ui/dialog';
	import * as Drawer from '$lib/components/ui/drawer';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import * as Field from '$lib/components/ui/field';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Spinner } from '$lib/components/ui/spinner';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis-vertical';

	type Props = {
		object: KubeObject;
		gvr: GVR;
		resource?: ApiResource;
		onchanged?: () => void;
		/**
		 * Opens the YAML editor. Absent when the user cannot replace the object.
		 *
		 * Listed here as well as on the YAML tab because this menu is where k9s
		 * users look for `e` — and because the named actions above are the ones
		 * with guard rails, so the raw escape hatch belongs at the end of the
		 * same list rather than hidden behind a tab.
		 */
		onedit?: () => void;
	};
	let { object, gvr, resource, onchanged, onedit }: Props = $props();

	const transport = getTransport();

	let menuOpen = $state(false);
	let pending = $state<Action | undefined>(undefined);
	let typed = $state('');
	let replicas = $state('0');
	let running = $state(false);

	const actions = $derived(actionsFor(object, gvr, resource));
	const needsName = $derived(pending?.confirm === 'type-name');
	const needsReplicas = $derived(pending?.replicas !== undefined);
	const nameMatches = $derived(!needsName || typed === object.metadata.name);

	function choose(action: Action) {
		menuOpen = false;
		typed = '';
		replicas = String(action.replicas ?? 0);
		// `none` still opens a dialog when a value is needed — there is nothing to
		// confirm, but there is something to type.
		if (action.confirm === 'none' && action.replicas === undefined) {
			void execute(action);
			return;
		}
		pending = action;
	}

	async function execute(action: Action) {
		running = true;
		try {
			const message = await action.run({
				transport,
				gvr,
				object,
				value: action.replicas !== undefined ? Number(replicas) : undefined
			});
			toast.success(message);
			pending = undefined;

			// A deleted object has no detail page left to sit on.
			if (action.id === 'delete') await goto(resourceListHref(gvr));
			else onchanged?.();
		} catch (e) {
			// Each of these means something different to the person holding the
			// phone, so none of them collapse into "something went wrong".
			if (e instanceof Forbidden) {
				toast.error('Not allowed', { description: 'Your RBAC does not permit this.' });
			} else if (e instanceof ApplyConflict) {
				toast.error('Conflict', {
					description: `Owned by ${e.managers.join(', ') || 'another controller'}.`
				});
			} else if (e instanceof KubeError) {
				toast.error(`Rejected (${e.code})`, { description: e.message });
			} else {
				toast.error('Failed', { description: e instanceof Error ? e.message : String(e) });
			}
		} finally {
			running = false;
		}
	}
</script>

{#snippet items()}
	{#if onedit}
		<button
			type="button"
			onclick={() => {
				menuOpen = false;
				onedit?.();
			}}
			class="flex w-full flex-col items-start gap-0.5 rounded-md px-3 py-2.5 text-left hover:bg-accent"
		>
			<span class="text-sm font-medium">Edit YAML</span>
			<span class="text-xs text-muted-foreground">
				Replaces the object outright, the way <span class="font-mono">kubectl edit</span> does.
			</span>
		</button>
	{/if}
	{#each actions as action (action.id)}
		<button
			type="button"
			onclick={() => choose(action)}
			class="flex w-full flex-col items-start gap-0.5 rounded-md px-3 py-2.5 text-left hover:bg-accent"
		>
			<span class={['text-sm font-medium', action.destructive && 'text-destructive']}>
				{action.label}
			</span>
			{#if action.description}
				<span class="text-xs text-muted-foreground">{action.description}</span>
			{/if}
		</button>
	{/each}
{/snippet}

{#if actions.length || onedit}
	{#if media.desktop}
		<DropdownMenu.Root bind:open={menuOpen}>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Button {...props} variant="ghost" size="icon" aria-label="Actions">
						<EllipsisIcon />
					</Button>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content align="end" class="w-72 p-1">
				<DropdownMenu.Group>
					{@render items()}
				</DropdownMenu.Group>
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	{:else}
		<Drawer.Root bind:open={menuOpen}>
			<Drawer.Trigger>
				{#snippet child({ props })}
					<Button {...props} variant="ghost" size="icon" aria-label="Actions">
						<EllipsisIcon />
					</Button>
				{/snippet}
			</Drawer.Trigger>
			<Drawer.Content>
				<Drawer.Header class="pb-1">
					<Drawer.Title>Actions</Drawer.Title>
					<Drawer.Description class="truncate text-xs">
						{describeTarget(object, gvr)}
					</Drawer.Description>
				</Drawer.Header>
				<!-- Destructive actions sit at the top, away from the thumb: the
				     bottom of a sheet is where the finger already is. -->
				<div class="flex flex-col gap-0.5 p-2 pb-6">
					{@render items()}
				</div>
			</Drawer.Content>
		</Drawer.Root>
	{/if}
{/if}

{#if pending && needsReplicas}
	<Dialog.Root open onOpenChange={(v) => !v && (pending = undefined)}>
		<Dialog.Content class="max-w-sm">
			<Dialog.Header>
				<Dialog.Title>{pending.label}</Dialog.Title>
				<Dialog.Description class="text-xs">{describeTarget(object, gvr)}</Dialog.Description>
			</Dialog.Header>
			<Field.FieldGroup>
				<Field.Field>
					<Field.FieldLabel for="replicas">Replicas</Field.FieldLabel>
					<Input id="replicas" type="number" min="0" inputmode="numeric" bind:value={replicas} />
					<Field.FieldDescription>
						Currently {pending.replicas}. Zero stops the workload without deleting it.
					</Field.FieldDescription>
				</Field.Field>
			</Field.FieldGroup>
			<Dialog.Footer>
				<Button variant="outline" onclick={() => (pending = undefined)}>Cancel</Button>
				<Button disabled={running || replicas === ''} onclick={() => pending && execute(pending)}>
					{#if running}<Spinner data-icon="inline-start" />{/if}
					Apply
				</Button>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Root>
{:else if pending}
	<AlertDialog.Root open onOpenChange={(v) => !v && (pending = undefined)}>
		<AlertDialog.Content>
			<AlertDialog.Header>
				<AlertDialog.Title>{pending.label}?</AlertDialog.Title>
				<AlertDialog.Description class="flex flex-col gap-2">
					<span class="text-xs">{describeTarget(object, gvr)}</span>
					{#if pending.description}
						<span>{pending.description}</span>
					{/if}
				</AlertDialog.Description>
			</AlertDialog.Header>

			{#if needsName}
				<Field.FieldGroup>
					<Field.Field>
						<Field.FieldLabel for="confirm-name">
							Type <span class="font-mono">{object.metadata.name}</span> to confirm
						</Field.FieldLabel>
						<Input
							id="confirm-name"
							bind:value={typed}
							autocapitalize="off"
							autocorrect="off"
							spellcheck="false"
						/>
					</Field.Field>
				</Field.FieldGroup>
			{/if}

			<AlertDialog.Footer>
				<AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
				<Button
					variant={pending.destructive ? 'destructive' : 'default'}
					disabled={running || !nameMatches}
					onclick={() => pending && execute(pending)}
				>
					{#if running}<Spinner data-icon="inline-start" />{/if}
					{pending.label}
				</Button>
			</AlertDialog.Footer>
		</AlertDialog.Content>
	</AlertDialog.Root>
{/if}
