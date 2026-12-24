<script lang="ts">
	import ClusterCard from '$lib/components/ClusterCard.svelte';
	import DemoCard from '$lib/components/DemoCard.svelte';
	import PairDevice from '$lib/components/PairDevice.svelte';
	import ShortcutField from '$lib/components/ShortcutField.svelte';
	import FontSettings from '$lib/components/FontSettings.svelte';
	import ToolboxSettings from '$lib/components/ToolboxSettings.svelte';
	import { getAppState } from '$lib/stores/context';
	import { getTransport } from '$lib/transport';
	import * as Alert from '$lib/components/ui/alert';
	import * as Card from '$lib/components/ui/card';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Separator } from '$lib/components/ui/separator';
	import * as ToggleGroup from '$lib/components/ui/toggle-group';
	import { theme, THEME_MODES } from '$lib/theme.svelte';
	import MonitorIcon from '@lucide/svelte/icons/monitor';
	import MoonIcon from '@lucide/svelte/icons/moon';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import ShieldIcon from '@lucide/svelte/icons/shield';
	import SunIcon from '@lucide/svelte/icons/sun';
	import TerminalIcon from '@lucide/svelte/icons/square-terminal';

	const app = getAppState();
	const transport = getTransport();

	const identity = $derived(app.session?.identity);
	const features = $derived(app.session?.features);

	const TRANSPORT = {
		tauri: 'Native application: calls go straight to the apiserver.',
		http: 'Web application: calls go through the proxy, which knows who signed in.',
		demo: 'Demo: calls go to a cluster held in this page. The context decides what you may do.'
	};

	const THEME_ICONS = { light: SunIcon, dark: MoonIcon, system: MonitorIcon };
	const THEME_LABELS = { light: 'Light', dark: 'Dark', system: 'System' };
</script>

<svelte:head><title>Settings — Guaita</title></svelte:head>

<!-- Scrolling on the outside, stacking on the inside: as direct flex
     children of a bounded box the cards would shrink to fit instead of
     keeping their own height. -->
<div class="min-h-0 flex-1 overflow-y-auto">
	<div class="mx-auto flex w-full max-w-3xl flex-col gap-7 px-3 pt-3 pb-8 md:px-6 md:pt-5">
		<h1 class="text-xl font-bold text-primary">settings</h1>

		<Card.Root>
			<Card.Header>
				<Card.Title class="text-sm">Appearance</Card.Title>
				<Card.Description>
					{#if transport.kind === 'tauri'}
						Applies to the status bar and the window frame as well as to the page.
					{:else}
						Stored in this browser. <span class="font-medium">System</span> keeps following the device,
						including when it switches on its own at sunset.
					{/if}
				</Card.Description>
			</Card.Header>
			<Card.Content>
				<!-- `type="single"` with a forced value rather than `bind:`: the group
				     would happily deselect on a second tap, and "no theme" is not a
				     state this application has. -->
				<ToggleGroup.Root
					type="single"
					variant="outline"
					value={theme.preference}
					onValueChange={(value) => value && theme.set(value as (typeof THEME_MODES)[number])}
					class="w-full"
				>
					{#each THEME_MODES as option (option)}
						{@const Icon = THEME_ICONS[option]}
						<ToggleGroup.Item
							value={option}
							class="flex-1 gap-1.5"
							aria-label={THEME_LABELS[option]}
						>
							<Icon />
							<span class="text-xs">{THEME_LABELS[option]}</span>
						</ToggleGroup.Item>
					{/each}
				</ToggleGroup.Root>
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header>
				<Card.Title class="text-sm">Reading</Card.Title>
				<Card.Description>
					Size and typeface for the panes you read, each on its own: logs and YAML are scanned in
					bulk, a shell is typed into, describe is prose.
				</Card.Description>
			</Card.Header>
			<Card.Content>
				<FontSettings />
			</Card.Content>
		</Card.Root>

		{#if transport.kind !== 'demo'}
			<Card.Root>
				<Card.Header>
					<Card.Title class="text-sm">Toolbox</Card.Title>
					<Card.Description>
						{#if transport.kind === 'tauri'}
							The native application has no server to ask, so it has to be told where the toolbox
							is.
						{:else}
							Configured on the server. Setting it here overrides that, for this browser only.
						{/if}
					</Card.Description>
				</Card.Header>
				<Card.Content>
					<ToolboxSettings />
				</Card.Content>
			</Card.Root>
		{/if}

		{#if app.toolbox}
			<Card.Root>
				<Card.Header>
					<Card.Title class="text-sm">Toolbox shortcut</Card.Title>
					<Card.Description>
						Opens the toolbox in a window of its own, without browser chrome. Press it again to
						close: a hidden window still holds a session open against the apiserver.
					</Card.Description>
				</Card.Header>
				<Card.Content>
					<ShortcutField />
				</Card.Content>
			</Card.Root>
		{/if}

		{#if transport.kind === 'tauri'}
			<ClusterCard />
		{:else if features?.pairing}
			<!-- Web only: this is the side that holds a cluster credential and can
			     mint a scoped one for a handset. -->
			<PairDevice />
		{/if}

		<Card.Root>
			<Card.Header>
				<Card.Title class="text-sm">Identity</Card.Title>
				<Card.Description>
					{TRANSPORT[transport.kind]}
				</Card.Description>
			</Card.Header>
			<Card.Content class="flex flex-col gap-3">
				{#if identity?.authenticated}
					<div class="flex flex-col gap-1">
						<span class="text-sm font-medium">{identity.displayName ?? identity.username}</span>
						<span class="font-mono text-xs text-muted-foreground">{identity.username}</span>
					</div>
					{#if identity.groups.length}
						<div class="flex flex-wrap gap-1.5">
							{#each identity.groups as group (group)}
								<Badge variant="secondary">{group}</Badge>
							{/each}
						</div>
					{/if}
				{:else if transport.kind === 'http'}
					<Alert.Root>
						<ShieldIcon />
						<Alert.Title>No identity forwarded</Alert.Title>
						<Alert.Description>
							The server does not read authentication headers. Calls use the server’s own
							credential, with no per-user distinction.
						</Alert.Description>
					</Alert.Root>
				{/if}

				{#if transport.kind === 'http' && features && !features.terminal}
					<Alert.Root>
						<TerminalIcon />
						<Alert.Title>Terminal disabled</Alert.Title>
						<Alert.Description>
							Pods show no Shell tab. Set <span class="font-mono">TERMINAL_ENABLED=true</span> on the
							server to enable it.
						</Alert.Description>
					</Alert.Root>
				{/if}

				{#if transport.kind === 'http' && features && !features.impersonation && identity?.authenticated}
					<Alert.Root>
						<ShieldIcon />
						<Alert.Title>Impersonation disabled</Alert.Title>
						<Alert.Description>
							Requests use the server’s own credential: your personal RBAC does not apply, and the
							apiserver audit trail will not carry your name.
						</Alert.Description>
					</Alert.Root>
				{/if}
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header>
				<Card.Title class="text-sm">Cluster</Card.Title>
				<Card.Description>
					{app.contexts.length > 1
						? 'Switch from the header, or from the command palette.'
						: 'Type index, cached for ten minutes.'}
				</Card.Description>
			</Card.Header>
			<Card.Content class="flex flex-col gap-2">
				{#if app.currentContext}
					<div class="flex items-center justify-between gap-2 text-sm">
						<span class="text-muted-foreground">Context</span>
						<span class="truncate font-medium">{app.currentContext.name}</span>
					</div>
					<div class="flex items-center justify-between gap-2 text-sm">
						<span class="text-muted-foreground">Cluster</span>
						<span class="truncate">{app.currentContext.cluster}</span>
					</div>
					{#if app.currentContext.server}
						<div class="flex items-center justify-between gap-2 text-sm">
							<span class="shrink-0 text-muted-foreground">Server</span>
							<span class="truncate font-mono text-xs">{app.currentContext.server}</span>
						</div>
					{/if}
					<Separator />
				{/if}
				<div class="flex items-center justify-between gap-2 text-sm">
					<span class="text-muted-foreground">Discovered types</span>
					<span class="tabular-nums">{app.discovery?.all.length ?? 0}</span>
				</div>
				<Separator />
				<div class="flex items-center justify-between gap-2 text-sm">
					<span class="text-muted-foreground">Namespaces</span>
					<span class="tabular-nums">{app.namespaces.length}</span>
				</div>
			</Card.Content>
			<Card.Footer>
				<Button
					variant="outline"
					size="sm"
					onclick={() => app.ensureDiscovery(true).catch(() => {})}
				>
					<RefreshCwIcon data-icon="inline-start" />
					Refresh discovery
				</Button>
			</Card.Footer>
		</Card.Root>

		{#if transport.kind !== 'demo'}<DemoCard />{/if}
	</div>
</div>
