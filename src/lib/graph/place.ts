import dagre from '@dagrejs/dagre';
import type { Graph } from '$lib/kube/graph';

/**
 * Where everything goes: dagre, and nothing about the canvas.
 *
 * Kept apart from `layout.ts` so it can be tried on whole clusters without a
 * browser. A layout that throws draws an empty frame, and no type check or
 * graph test sees it coming.
 */

/** Top to bottom, or left to right. */
export type Direction = 'TB' | 'LR';

export type Point = { x: number; y: number };
/** Centre and size, as dagre speaks. */
export type Box = Point & { width: number; height: number };

export type Placement = {
	/** The box of a node or of a group. A group has none when frames were given up. */
	box: (id: string) => Box | undefined;
	/** The route of an edge, endpoints included. */
	route: (source: string, target: string) => Point[];
};

/**
 * Fixed, because dagre needs a size before anything is rendered and measuring
 * first would mean laying out twice. Wide enough for `external-secrets-webhook`
 * on two lines at the sizes the node component uses.
 */
export const NODE_WIDTH = 184;
export const NODE_HEIGHT = 58;

/**
 * What to try, in order of how good the picture is.
 *
 * Dagre's default ranking sometimes puts two linked nodes on the same spot
 * when there are frames, and then throws on the line between them ("Not
 * possible to find intersection inside of the rectangle"). Its other two
 * rankings do not go through that code. Losing the frames comes last: it is
 * still every box and every link.
 */
const ATTEMPTS = [
	{ ranker: 'network-simplex', frames: true },
	{ ranker: 'tight-tree', frames: true },
	{ ranker: 'longest-path', frames: true },
	{ ranker: 'longest-path', frames: false }
] as const;

/**
 * Places a graph.
 *
 * Groups are handed to dagre as compound parents rather than laid out
 * separately and packed afterwards. Flux is the reason: a Kustomization in
 * `flux-system` applies objects in half the namespaces of the cluster, so
 * edges cross group boundaries constantly, and a per-group layout would have
 * nothing sensible to do with them.
 */
export function place(graph: Graph, direction: Direction): Placement {
	let failure: unknown;
	for (const { ranker, frames } of ATTEMPTS) {
		try {
			return run(graph, direction, ranker, frames);
		} catch (error) {
			failure = error;
		}
	}
	throw failure;
}

function run(graph: Graph, direction: Direction, ranker: string, frames: boolean): Placement {
	const g = new dagre.graphlib.Graph({ compound: true });
	g.setGraph({
		rankdir: direction,
		ranker,
		// Roomy on both axes, and not by taste. Edges are routed around the
		// boxes they pass, so the lanes between ranks are where a long edge
		// actually travels — at 56 there was no lane and everything overlapped.
		// `edgesep` is what keeps two edges sharing a lane from being drawn on
		// top of each other.
		ranksep: 110,
		nodesep: 36,
		edgesep: 24,
		marginx: 24,
		marginy: 24
	});
	g.setDefaultEdgeLabel(() => ({}));

	if (frames) for (const group of graph.groups) g.setNode(group.id, {});

	for (const node of graph.nodes) {
		g.setNode(node.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
		if (frames && node.group) g.setParent(node.id, node.group);
	}

	for (const edge of graph.edges) g.setEdge(edge.source, edge.target);

	dagre.layout(g);

	return {
		box: (id) => (g.hasNode(id) ? (g.node(id) as Box) : undefined),
		route: (source, target) => g.edge(source, target)?.points ?? []
	};
}
