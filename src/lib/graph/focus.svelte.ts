import { getContext, setContext } from 'svelte';
import type { GraphEdge } from '$lib/kube/graph';

const KEY = Symbol('graph-focus');

/**
 * What the pointer is on, and what that connects to.
 *
 * Kept out of the node and edge arrays on purpose. Those are handed to
 * SvelteFlow, which mutates them as the user drags and selects; rebuilding
 * them on every hover would fight that and throw away drag positions. Each
 * node and edge reads this instead and decides for itself whether it is part
 * of what is being looked at.
 *
 * Held in Svelte context rather than at module scope so two graphs on screen
 * at once — a chain tab and something else — never dim each other.
 */
export class GraphFocus {
	/** Under the pointer. Transient. */
	hovered = $state<string | undefined>(undefined);
	/** Last tapped. Survives the pointer leaving, so a phone can use this too. */
	pinned = $state<string | undefined>(undefined);

	#edges = $state.raw<GraphEdge[]>([]);

	/** Rebuilt when the graph changes. */
	setEdges(edges: GraphEdge[]): void {
		this.#edges = edges;
	}

	/**
	 * Hover wins over the pin: moving the pointer somewhere else is a question
	 * about that other thing, and leaving the pin in charge would make the
	 * graph answer the previous one.
	 */
	get active(): string | undefined {
		return this.hovered ?? this.pinned;
	}

	/** True when anything is focused, so the rest can step back. */
	get dimming(): boolean {
		return this.active !== undefined;
	}

	/**
	 * What stays lit: the focused node, what it touches, and everything above
	 * it to the top.
	 *
	 * One hop was not enough. Where a pod comes from is four or five boxes away
	 * — ReplicaSet, Deployment, HelmRelease, Kustomization, repository — and
	 * that is the line the eye is trying to follow. Downwards one hop is: below
	 * a Kustomization is everything it applied.
	 */
	#lit = $derived.by(() => {
		const active = this.active;
		if (!active) return undefined;

		const above = new Set([active]);
		const edges = new Set<string>();
		const nodes = new Set([active]);

		const inbound = new Map<string, GraphEdge[]>();
		for (const edge of this.#edges) {
			const list = inbound.get(edge.target);
			if (list) list.push(edge);
			else inbound.set(edge.target, [edge]);
		}
		const pending = [active];
		for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
			for (const edge of inbound.get(id) ?? []) {
				edges.add(edge.id);
				nodes.add(edge.source);
				if (above.has(edge.source)) continue;
				above.add(edge.source);
				pending.push(edge.source);
			}
		}
		for (const edge of this.#edges) {
			if (edge.source !== active) continue;
			edges.add(edge.id);
			nodes.add(edge.target);
		}
		return { nodes, edges };
	});

	nodeLit(id: string): boolean {
		return this.#lit?.nodes.has(id) ?? true;
	}

	edgeLit(id: string): boolean {
		return this.#lit?.edges.has(id) ?? true;
	}

	/** The node itself, as opposed to its neighbours — worth a stronger mark. */
	isActive(id: string): boolean {
		return this.active === id;
	}
}

export function setGraphFocus(focus: GraphFocus): void {
	setContext(KEY, focus);
}

/**
 * Nodes and edges render inside SvelteFlow, which renders inside the graph
 * component — so the context set there reaches them.
 */
export function getGraphFocus(): GraphFocus | undefined {
	return getContext<GraphFocus | undefined>(KEY);
}
