<script lang="ts">
	import { Background, Controls, Panel, SvelteFlow, type Edge, type Node } from '@xyflow/svelte';
	import '@xyflow/svelte/dist/style.css';
	import GraphGroupNode from '$lib/components/GraphGroupNode.svelte';
	import GraphResourceNode from '$lib/components/GraphResourceNode.svelte';
	import GraphRoutedEdge from '$lib/components/GraphRoutedEdge.svelte';
	import { GraphFocus, setGraphFocus } from '$lib/graph/focus.svelte';
	import { layout, type Direction } from '$lib/graph/layout';
	import type { Graph, GraphNode } from '$lib/kube/graph';
	import { media } from '$lib/media.svelte';
	import { theme } from '$lib/theme.svelte';
	import { Button } from '$lib/components/ui/button';
	import MaximizeIcon from '@lucide/svelte/icons/maximize';
	import MinimizeIcon from '@lucide/svelte/icons/minimize';

	type Props = {
		graph: Graph;
		onselect: (node: GraphNode | undefined) => void;
		/** Highlighted as the subject of the view, when there is one. */
		rootId?: string;
		/** Forces a direction. Left unset, it follows the viewport. */
		direction?: Direction;
	};

	let { graph, onselect, rootId, direction }: Props = $props();

	/**
	 * Top to bottom on a phone, left to right on a wide screen.
	 *
	 * A chain read on a handset is scrolled, and scrolling down is the gesture
	 * the device is built around — following it sideways means dragging, which
	 * fights the page. The fan-out does spread wider this way, but panning
	 * across a rank of secrets is an occasional move, where walking the chain
	 * is the whole point of the view.
	 */
	const resolved = $derived<Direction>(direction ?? (media.desktop ? 'LR' : 'TB'));

	const nodeTypes = { resource: GraphResourceNode, resourceGroup: GraphGroupNode };
	const edgeTypes = { routed: GraphRoutedEdge };

	/**
	 * Fit the graph, but never below legibility.
	 *
	 * Fitting seventeen nodes into a 390px viewport lands at 0.16, where the
	 * labels are texture rather than text. Overflowing and letting the user pan
	 * is the better failure. The flow's own `minZoom` stays lower, because
	 * zooming out that far to find your bearings is a deliberate act.
	 */
	const FIT = { padding: 0.1, minZoom: 0.45, maxZoom: 1.25 };

	let nodes = $state.raw<Node[]>([]);
	let edges = $state.raw<Edge[]>([]);

	/**
	 * Re-laid out whenever the graph or the direction changes.
	 *
	 * `$state.raw` rather than `$state`: SvelteFlow mutates these arrays as the
	 * user drags and selects, and deep reactivity over a few hundred nodes
	 * turns every pointer move into a proxy storm.
	 */
	$effect(() => {
		const next = layout(graph, resolved, rootId);
		nodes = next.nodes;
		edges = next.edges;
	});

	// --- what is being looked at -------------------------------------------
	const focus = new GraphFocus();
	setGraphFocus(focus);

	$effect(() => {
		focus.setEdges(graph.edges);
	});

	// The pin outlives the pointer: on a phone there is no hover, so a tap has
	// to be what lights the neighbourhood up — and it is also what opens the
	// drawer, so the two agree by construction.
	//
	// Nothing is pinned to start with, not even the subject of the view: it has
	// its ring, and dimming the rest of a chain would grey out the far end,
	// which is what the chain was opened for.
	$effect(() => {
		void [graph, resolved];
		focus.hovered = undefined;
		focus.pinned = undefined;
	});

	// --- full screen ---------------------------------------------------------
	let host = $state<HTMLDivElement | undefined>(undefined);
	let expanded = $state(false);

	/**
	 * Two mechanisms, because neither alone is enough.
	 *
	 * Pinning the container over the page is the half that works everywhere:
	 * iOS Safari refuses the Fullscreen API for anything that is not a video,
	 * and a Tauri webview may or may not honour it. The native call goes on top
	 * because where it *is* honoured it also removes the browser's own chrome,
	 * which on a phone is a third of the height.
	 *
	 * A refusal is silent: the pinned container has already done the useful
	 * part, and a toast about a window-management API would be noise.
	 */
	async function toggleExpanded() {
		expanded = !expanded;
		try {
			if (expanded) await host?.requestFullscreen?.();
			else if (document.fullscreenElement) await document.exitFullscreen();
		} catch {
			// Unsupported or refused. The CSS half stands on its own.
		}
	}

	// Leaving full screen the browser's own way — Escape, a system gesture —
	// has to bring the layout back with it, or the page stays pinned over
	// itself with no exit that looks like one.
	$effect(() => {
		const onChange = () => {
			if (!document.fullscreenElement && expanded) expanded = false;
		};
		document.addEventListener('fullscreenchange', onChange);
		return () => document.removeEventListener('fullscreenchange', onChange);
	});

	/**
	 * Escape always gets out, whichever half took effect.
	 *
	 * It is tempting to defer to the browser when the native request succeeded —
	 * it has its own Escape handling — but that handling lives in the chrome,
	 * not in the DOM, and anything that swallows the keypass first leaves the
	 * page pinned with no way back. Calling both is idempotent: `exitFullscreen`
	 * on a document that is not in it simply rejects, and the `fullscreenchange`
	 * listener is a no-op once `expanded` is already false.
	 */
	function onKeydown(event: KeyboardEvent) {
		if (event.key !== 'Escape' || !expanded) return;
		event.preventDefault();
		expanded = false;
		if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
	}

	const byId = $derived(new Map(graph.nodes.map((n) => [n.id, n])));

	/**
	 * Frames answer for themselves.
	 *
	 * A Node is drawn as a container rather than as a box in the flow, so
	 * tapping the frame is the only way to ask what that machine is doing —
	 * and it is the same gesture as tapping anything else.
	 */
	const groupById = $derived(new Map(graph.groups.map((g) => [g.id, g])));

	// Untyped parameter destructuring: the exported `NodeEventWithPointer` is
	// generic over the pointer event, and naming it here pins it to a narrower
	// one than SvelteFlow actually passes.
	const onnodeclick = ({ node }: { node: Node }) => {
		focus.pinned = node.id;

		const resource = byId.get(node.id);
		if (resource) return onselect(resource);

		const group = groupById.get(node.id);
		if (!group?.object || !group.kind) return;

		onselect({
			id: node.id,
			kind: group.kind,
			name: group.label,
			health: group.health ?? { tone: 'unknown', label: '' },
			object: group.object
		});
	};
</script>

<!--
	`colorMode` is what makes SvelteFlow's own chrome — controls, minimap,
	attribution — follow the application instead of staying light. Everything we
	draw ourselves is already on CSS variables.
-->
<svelte:window onkeydown={onKeydown} />

<!-- The safe-area padding applies only while expanded: pinned to the viewport
     the container reaches under the notch and the gesture bar, which it does
     not when it sits inside the page. -->
<div
	bind:this={host}
	class={[
		'[&_.svelte-flow\_\_node]:cursor-pointer',
		expanded ? 'fixed inset-0 z-50 bg-background safe-top safe-x safe-bottom' : 'h-full w-full'
	]}
>
	<SvelteFlow
		bind:nodes
		bind:edges
		{nodeTypes}
		{edgeTypes}
		{onnodeclick}
		colorMode={theme.dark ? 'dark' : 'light'}
		fitView
		fitViewOptions={FIT}
		minZoom={0.15}
		maxZoom={2}
		nodesConnectable={false}
		elementsSelectable
		proOptions={{ hideAttribution: true }}
		onnodepointerenter={({ node }) => (focus.hovered = node.id)}
		onnodepointerleave={() => (focus.hovered = undefined)}
		onpaneclick={() => {
			// Tapping the background is how you ask the question "show me
			// everything again" — it clears the drawer and the highlight together.
			focus.pinned = undefined;
			onselect(undefined);
		}}
	>
		<Background patternColor="var(--color-border)" gap={20} />
		<Panel position="top-right">
			<Button
				variant="outline"
				size="icon"
				class="size-8"
				aria-label={expanded ? 'Leave full screen' : 'Full screen'}
				onclick={toggleExpanded}
			>
				{#if expanded}<MinimizeIcon />{:else}<MaximizeIcon />{/if}
			</Button>
		</Panel>
		<!-- Zoom and fit, no interactivity lock: this graph is already read-only
		     and the padlock would only offer to freeze panning. -->
		<Controls showLock={false} />
	</SvelteFlow>
</div>
