import { MarkerType, type Edge, type Node } from '@xyflow/svelte';
import type { EdgeTone, Graph, GraphNode } from '$lib/kube/graph';
import type { Tone } from '$lib/kube/health';
import { NODE_HEIGHT, NODE_WIDTH, place, type Direction, type Point } from './place';

/**
 * Placing the graph on a canvas.
 *
 * Dagre does the hard part — ranking a directed graph so edges mostly point
 * the same way and rarely cross. Everything here is translation: dagre speaks
 * in centres and absolute coordinates, SvelteFlow in top-left corners and, for
 * anything inside a group, coordinates relative to that group.
 */

export type { Direction, Point };

/**
 * Dagre pads its clusters already — measurably, about 32px sideways and 24px
 * top and bottom around the children it contains. Inflating the box on top of
 * that is what made adjacent namespaces overlap: dagre had placed them so they
 * touched, and every pixel added afterwards ate into the neighbour.
 *
 * So the box is used exactly as computed, and the label is drawn inside the
 * padding dagre already left empty above the first child.
 */
const GROUP_LABEL_HEIGHT = 18;

const TONE_COLOR: Record<EdgeTone, string> = {
	ok: 'var(--color-success)',
	pending: 'var(--color-warning)',
	broken: 'var(--color-destructive)'
};

export type ResourceNodeData = {
	node: GraphNode;
	direction: Direction;
	/** The object this view is about, when the view is about one. */
	isRoot: boolean;
};

/**
 * An SVG path through a polyline, with the corners rounded off.
 *
 * Dagre routes an edge as a sequence of points, and a long edge — a
 * HelmRelease reaching past a Deployment and a ReplicaSet to a Pod — is routed
 * *around* whatever lies between. Drawing a straight line between the two
 * handles instead, which is what the built-in edge types do, is what put those
 * lines through the middle of every box in the way.
 *
 * Rounded rather than square, because the corners land on top of each other at
 * the fan-out points and a pile of right angles reads as a single blob.
 */
export function roundedPath(points: Point[], radius = 8): string {
	if (points.length < 2) return '';

	const parts = [`M ${points[0].x},${points[0].y}`];

	for (let i = 1; i < points.length - 1; i++) {
		const [before, corner, after] = [points[i - 1], points[i], points[i + 1]];

		const inLength = Math.hypot(corner.x - before.x, corner.y - before.y);
		const outLength = Math.hypot(after.x - corner.x, after.y - corner.y);
		// Never round more than half a segment, or two adjacent corners eat each
		// other and the curve doubles back.
		const r = Math.min(radius, inLength / 2, outLength / 2);

		if (r < 0.5) {
			parts.push(`L ${corner.x},${corner.y}`);
			continue;
		}

		const enter = {
			x: corner.x - ((corner.x - before.x) / inLength) * r,
			y: corner.y - ((corner.y - before.y) / inLength) * r
		};
		const exit = {
			x: corner.x + ((after.x - corner.x) / outLength) * r,
			y: corner.y + ((after.y - corner.y) / outLength) * r
		};

		parts.push(`L ${enter.x},${enter.y}`, `Q ${corner.x},${corner.y} ${exit.x},${exit.y}`);
	}

	const last = points[points.length - 1];
	parts.push(`L ${last.x},${last.y}`);
	return parts.join(' ');
}

export type ResourceEdgeData = {
	/** Dagre's routing, minus its endpoints — the handles supply those. */
	waypoints: Point[];
	color: string;
};

export type GroupNodeData = {
	label: string;
	count: number;
	/** Drawn inside the padding dagre left above the children. */
	labelHeight: number;
	kind?: string;
	tone?: Tone;
	/** A frame with an object behind it can be tapped like any other node. */
	clickable: boolean;
};

/** Turns a placement into the nodes and edges SvelteFlow draws. */
export function layout(
	graph: Graph,
	direction: Direction,
	rootId?: string
): { nodes: Node[]; edges: Edge[] } {
	const placed = place(graph, direction);

	// --- groups first -------------------------------------------------------
	//
	// SvelteFlow resolves a child's position against its parent, so the parent
	// has to already be in the array when the child is read. Order is not a
	// detail here: a child listed first lands at an absolute position and jumps
	// on the first re-render.
	const nodes: Node[] = [];
	const origins = new Map<string, { x: number; y: number }>();

	for (const group of graph.groups) {
		const box = placed.box(group.id);
		if (!box) continue;

		const x = box.x - box.width / 2;
		const y = box.y - box.height / 2;
		origins.set(group.id, { x, y });

		nodes.push({
			id: group.id,
			type: 'resourceGroup',
			position: { x, y },
			width: box.width,
			height: box.height,
			data: {
				label: group.label,
				count: graph.nodes.filter((n) => n.group === group.id).length,
				labelHeight: GROUP_LABEL_HEIGHT,
				kind: group.kind,
				tone: group.health?.tone,
				clickable: !!group.object
			} satisfies GroupNodeData,
			draggable: false,
			// Selectable only where there is something to show. A namespace we
			// never fetched has no object behind its frame, and a box that
			// highlights on tap and then opens nothing is worse than an inert one.
			selectable: !!group.object
		});
	}

	for (const node of graph.nodes) {
		const box = placed.box(node.id);
		if (!box) continue;

		const absolute = { x: box.x - NODE_WIDTH / 2, y: box.y - NODE_HEIGHT / 2 };
		const origin = node.group ? origins.get(node.group) : undefined;

		nodes.push({
			id: node.id,
			type: 'resource',
			position: origin ? { x: absolute.x - origin.x, y: absolute.y - origin.y } : absolute,
			...(origin ? { parentId: node.group, extent: 'parent' as const } : {}),
			width: NODE_WIDTH,
			height: NODE_HEIGHT,
			data: { node, direction, isRoot: node.id === rootId } satisfies ResourceNodeData
		});
	}

	const edges: Edge[] = graph.edges.map((edge) => {
		// Dagre's own routing, minus its endpoints. It clips those to the node
		// border along the line's angle, which does not coincide with the fixed
		// handles the flow draws from; the edge component substitutes the real
		// handle positions and keeps the bends in between.
		const routed = placed.route(edge.source, edge.target);
		const waypoints = routed.slice(1, -1).map(({ x, y }) => ({ x, y }));

		return {
			id: edge.id,
			source: edge.source,
			target: edge.target,
			type: 'routed',
			// Only the ones still moving. An animated edge draws the eye, so making
			// every edge animated would mean none of them does.
			animated: edge.tone === 'pending',
			// No label. Carrying the relation on every edge is what turned the
			// fan-out points into a pile of overlapping words; the arrow and the
			// two kinds it joins already say `mounts` or `owns`, and the drawer
			// spells it out for the cases that do not.
			data: { waypoints, color: TONE_COLOR[edge.tone] } satisfies ResourceEdgeData,
			style: `stroke: ${TONE_COLOR[edge.tone]}; stroke-width: 1.5;`,
			markerEnd: {
				type: MarkerType.ArrowClosed,
				width: 14,
				height: 14,
				color: TONE_COLOR[edge.tone]
			}
		};
	});

	return { nodes, edges };
}
