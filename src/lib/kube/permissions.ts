import type { PermissionSet } from './transport';
import type { GVR } from './types';

export type ResourceRule = {
	verbs?: string[];
	apiGroups?: string[];
	resources?: string[];
	resourceNames?: string[];
};

export type SelfSubjectRulesReview = {
	status?: {
		resourceRules?: ResourceRule[];
		incomplete?: boolean;
		evaluationError?: string;
	};
};

function matches(patterns: string[] | undefined, value: string): boolean {
	if (!patterns?.length) return false;
	return patterns.some((p) => p === '*' || p === value);
}

/**
 * Flattens a SelfSubjectRulesReview into a local predicate.
 *
 * One request per namespace replaces N SelfSubjectAccessReview calls, and the
 * answer fits in memory: every table row can then decide whether to show its
 * delete action without touching the network.
 *
 * `incomplete: true` means the authorizer cannot enumerate rules (webhook,
 * Node authorizer). We then allow everything and let the apiserver refuse:
 * hiding a button that works is worse than showing one that returns 403.
 */
export function permissionsFrom(review: SelfSubjectRulesReview): PermissionSet {
	const status = review.status;
	if (!status || status.incomplete || status.evaluationError) return { allows: () => true };

	const rules = status.resourceRules ?? [];
	const cache = new Map<string, boolean>();

	return {
		allows(verb: string, gvr: GVR): boolean {
			const key = `${verb} ${gvr.group}/${gvr.resource}`;
			const hit = cache.get(key);
			if (hit !== undefined) return hit;

			const ok = rules.some(
				(r) =>
					matches(r.verbs, verb) &&
					matches(r.apiGroups, gvr.group) &&
					matches(r.resources, gvr.resource)
			);
			cache.set(key, ok);
			return ok;
		}
	};
}

/** Body of the SelfSubjectRulesReview request for a given namespace. */
export function rulesReviewBody(namespace: string) {
	return {
		apiVersion: 'authorization.k8s.io/v1',
		kind: 'SelfSubjectRulesReview',
		spec: { namespace }
	};
}
