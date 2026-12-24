import { quantity } from './format';
import type { KubeObject } from './types';

/**
 * What a pod asks for, and what it is allowed.
 *
 * Init containers run before the others and are gone by the time the rest
 * start, so a pod reserves the *maximum* of the two rather than their sum —
 * the same rule the scheduler applies. Getting this wrong inflates every
 * percentage on a pod that has an init container.
 */

export type Resources = { cpu: number; memory: number };

type Container = {
	resources?: {
		requests?: { cpu?: string; memory?: string };
		limits?: { cpu?: string; memory?: string };
	};
};

function total(pod: KubeObject, field: 'requests' | 'limits'): Resources {
	const containers = (pod.spec?.containers ?? []) as Container[];
	const inits = (pod.spec?.initContainers ?? []) as Container[];

	const sum = (list: Container[], key: 'cpu' | 'memory') =>
		list.reduce((n, c) => n + quantity(c.resources?.[field]?.[key]), 0);
	const max = (list: Container[], key: 'cpu' | 'memory') =>
		list.reduce((n, c) => Math.max(n, quantity(c.resources?.[field]?.[key])), 0);

	return {
		cpu: Math.max(sum(containers, 'cpu'), max(inits, 'cpu')),
		memory: Math.max(sum(containers, 'memory'), max(inits, 'memory'))
	};
}

export const podRequests = (pod: KubeObject): Resources => total(pod, 'requests');
export const podLimits = (pod: KubeObject): Resources => total(pod, 'limits');

/**
 * Usage as a percentage of a budget, or undefined when there is no budget.
 *
 * A pod with no limit is not "at 0%" — the question does not apply, and
 * printing a number there invents a ceiling that does not exist.
 */
export function against(used: number, budget: number): number | undefined {
	return budget > 0 ? Math.round((used / budget) * 100) : undefined;
}
