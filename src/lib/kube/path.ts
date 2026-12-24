import type { GVR, ListOptions } from './types';

/** Group root: the core group lives under /api, everything else under /apis. */
export function apiRoot(gvr: GVR): string {
	return gvr.group ? `apis/${gvr.group}/${gvr.version}` : `api/${gvr.version}`;
}

/**
 * Path of a collection, relative to the apiserver root and without a leading
 * slash — the shape the web proxy validates and kube-rs expects.
 */
export function collectionPath(gvr: GVR, namespace?: string): string {
	const root = apiRoot(gvr);
	return namespace ? `${root}/namespaces/${namespace}/${gvr.resource}` : `${root}/${gvr.resource}`;
}

/** Path of a single object, with an optional subresource (`scale`, `log`, `status`). */
export function objectPath(
	gvr: GVR,
	name: string,
	namespace?: string,
	subresource?: string
): string {
	const base = `${collectionPath(gvr, namespace)}/${encodeURIComponent(name)}`;
	return subresource ? `${base}/${subresource}` : base;
}

/** `apiVersion` as it appears in a manifest. */
export function apiVersionOf(gvr: GVR): string {
	return gvr.group ? `${gvr.group}/${gvr.version}` : gvr.version;
}

/** Inverse of `apiVersionOf`. */
export function splitApiVersion(apiVersion: string): { group: string; version: string } {
	const i = apiVersion.indexOf('/');
	return i === -1
		? { group: '', version: apiVersion }
		: { group: apiVersion.slice(0, i), version: apiVersion.slice(i + 1) };
}

/** Canonical key of a resource in the discovery index. */
export function gvrKey(gvr: GVR): string {
	return `${gvr.group}/${gvr.version}/${gvr.resource}`;
}

export function parseGvrKey(key: string): GVR {
	const [group, version, resource] = key.split('/');
	return { group, version, resource };
}

/**
 * Query string of a list/watch. Empty keys are dropped: the apiserver reads
 * `labelSelector=` as an empty selector, which is correct but pollutes logs
 * and caches.
 */
export function listQuery(opts: ListOptions = {}, extra: Record<string, string> = {}): string {
	const q = new URLSearchParams();
	if (opts.labelSelector) q.set('labelSelector', opts.labelSelector);
	if (opts.fieldSelector) q.set('fieldSelector', opts.fieldSelector);
	if (opts.limit) q.set('limit', String(opts.limit));
	if (opts.continue) q.set('continue', opts.continue);
	if (opts.resourceVersion !== undefined) q.set('resourceVersion', opts.resourceVersion);
	for (const [k, v] of Object.entries(extra)) if (v) q.set(k, v);
	return q.toString();
}

/** Accept header asking for the Table rendering rather than raw objects. */
export const TABLE_ACCEPT = 'application/json;as=Table;v=v1;g=meta.k8s.io,application/json;q=0.9';

/**
 * Accept header asking for metadata only.
 *
 * The apiserver answers with a PartialObjectMetadataList: every item carries
 * `metadata` and nothing else — no `spec`, no `data`, no `status`. The `q=0.9`
 * fallback matters on aggregated APIs that do not implement the conversion.
 */
export const METADATA_ACCEPT =
	'application/json;as=PartialObjectMetadataList;v=v1;g=meta.k8s.io,application/json;q=0.9';

/** Accept header for a list, given the format asked for. */
export function listAccept(format: ListOptions['format']): string {
	if (format === 'object') return 'application/json';
	if (format === 'metadata') return METADATA_ACCEPT;
	return TABLE_ACCEPT;
}
