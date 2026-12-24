import { resolve } from '$app/paths';
import type { GVR } from '$lib/kube/types';

/**
 * URL <-> GVR.
 *
 * The core group is empty in the API; it becomes `core` in the URL, because an
 * empty segment would break routing. Same reason for `_` in place of the
 * namespace of cluster-scoped resources.
 *
 * We go through `resolve()` rather than string concatenation: route ids are
 * checked at compile time, and name encoding happens once, correctly.
 */
const CORE = 'core';
const CLUSTER_SCOPED = '_';

export function resourceListHref(gvr: GVR): string {
	return resolve('/r/[group]/[version]/[resource]', {
		group: gvr.group || CORE,
		version: gvr.version,
		resource: gvr.resource
	});
}

export function resourceDetailHref(gvr: GVR, name: string, namespace?: string): string {
	return resolve('/r/[group]/[version]/[resource]/[namespace]/[name]', {
		group: gvr.group || CORE,
		version: gvr.version,
		resource: gvr.resource,
		namespace: namespace || CLUSTER_SCOPED,
		name
	});
}

export function gvrFromParams(params: { group: string; version: string; resource: string }): GVR {
	return {
		group: params.group === CORE ? '' : params.group,
		version: params.version,
		resource: params.resource
	};
}

export function namespaceFromParam(param: string | undefined): string | undefined {
	return !param || param === CLUSTER_SCOPED ? undefined : param;
}
