import { kept } from '$lib/kept';
import { changesQuery, parseChanges } from '$lib/kube/changes';
import { discoverWith } from '$lib/kube/discovery';
import { collectionPath, listAccept, listQuery, objectPath } from '$lib/kube/path';
import { permissionsFrom, rulesReviewBody } from '$lib/kube/permissions';
import {
	ALLOW_ALL,
	type ContextCatalog,
	type KubeTransport,
	type PermissionSet,
	type SessionInfo
} from '$lib/kube/transport';
import {
	kubeErrorFrom,
	type ApiResourceIndex,
	type DeleteOptions,
	type GVR,
	type KubeObject,
	type ListOptions,
	type ListResult,
	type LogOptions,
	type PatchType,
	type PodRef,
	type TableResult,
	type WatchEvent
} from '$lib/kube/types';
import { sseIterator } from './sse';

const PATCH_CONTENT_TYPE: Record<PatchType, string> = {
	merge: 'application/merge-patch+json',
	json: 'application/json-patch+json',
	strategic: 'application/strategic-merge-patch+json',
	apply: 'application/apply-patch+yaml'
};

/** Field manager name, visible in `managedFields` and in SSA conflicts. */
const FIELD_MANAGER = 'guaita';

/**
 * Which cluster this browser is talking to.
 *
 * Module-level rather than per-call, mirroring the native side where the
 * choice lives in Rust: every call site would otherwise have to remember to
 * pass it, and the one that forgets reads the wrong cluster silently.
 *
 * Per browser and not per server: two tabs on two clusters is a normal way to
 * work, and storing the choice server-side would make them fight. That is also
 * why it is persisted here — a reload should come back to the cluster you were
 * looking at, not to the deployment's default.
 */
const CONTEXT_KEY = 'guaita.context';
const CONTEXT_HEADER = 'x-guaita-context';

let activeContext: string | undefined = readStoredContext();

function readStoredContext(): string | undefined {
	if (typeof localStorage === 'undefined') return undefined;
	try {
		return kept(localStorage, CONTEXT_KEY) || undefined;
	} catch {
		return undefined;
	}
}

/**
 * The header every proxied call carries, or nothing at all when no context has
 * been chosen — in which case the server uses its own default. Sending an
 * empty header instead would look like a request for a context named "".
 */
function contextHeader(): Record<string, string> {
	return activeContext ? { [CONTEXT_HEADER]: activeContext } : {};
}

/**
 * The same thing for the streaming endpoints. EventSource and the browser's
 * WebSocket constructor cannot set headers, so those two read a parameter.
 *
 * Exported because the terminal builds its own `/api/exec` URL: the channel
 * protocol is not something the transport interface models, so that one call
 * site is outside this module and still has to name the cluster.
 */
export function withContext(search: URLSearchParams): URLSearchParams {
	if (activeContext) search.set('context', activeContext);
	return search;
}

async function call(path: string, init: RequestInit & { search?: string } = {}): Promise<Response> {
	const res = await fetch(`/api/k8s/${path}${init.search ?? ''}`, {
		...init,
		headers: { ...contextHeader(), ...init.headers }
	});
	if (!res.ok) {
		const body = await res.json().catch(() => ({ message: res.statusText }));
		throw kubeErrorFrom(res.status, body);
	}
	return res;
}

const callJson = async <T>(path: string, init?: RequestInit & { search?: string }): Promise<T> =>
	(await call(path, init)).json() as Promise<T>;

/**
 * Web transport: everything goes through the SvelteKit proxy, which holds the
 * cluster credential. The browser only ever sees an opaque session cookie.
 */
export const httpTransport: KubeTransport = {
	kind: 'http',

	async contexts(): Promise<ContextCatalog> {
		const res = await fetch('/api/contexts');
		if (!res.ok) return { contexts: [] };
		const catalog = (await res.json()) as ContextCatalog;

		// A stored choice that the deployment no longer serves — the kubeconfig
		// changed, or KUBE_CONTEXTS narrowed — is dropped rather than kept and
		// rejected on every later call.
		if (activeContext && !catalog.contexts.some((c) => c.name === activeContext)) {
			activeContext = undefined;
			try {
				localStorage.removeItem(CONTEXT_KEY);
			} catch {
				// Nothing to clean up if it was never stored.
			}
		}

		return { contexts: catalog.contexts, current: activeContext ?? catalog.current };
	},

	async useContext(name: string): Promise<void> {
		activeContext = name;
		try {
			localStorage.setItem(CONTEXT_KEY, name);
		} catch {
			// Private browsing: the choice still holds for this session.
		}
	},

	async session(): Promise<SessionInfo | undefined> {
		const res = await fetch('/api/session');
		return res.ok ? ((await res.json()) as SessionInfo) : undefined;
	},

	discovery(): Promise<ApiResourceIndex> {
		return discoverWith((path, accept) =>
			callJson(path, accept ? { headers: { Accept: accept } } : undefined)
		);
	},

	raw(path: string, signal?: AbortSignal): Promise<unknown> {
		return callJson(path, { signal });
	},

	list(gvr: GVR, opts: ListOptions = {}, signal?: AbortSignal): Promise<TableResult | ListResult> {
		return callJson(collectionPath(gvr, opts.namespace), {
			search: `?${listQuery(opts)}`,
			headers: { Accept: listAccept(opts.format) },
			signal
		});
	},

	async changes(gvr: GVR, opts: ListOptions, signal?: AbortSignal): Promise<WatchEvent[]> {
		// `fetch` and not EventSource: a body cut short rejects here, where an
		// EventSource would only fall silent.
		const res = await call(collectionPath(gvr, opts.namespace), {
			search: `?${changesQuery(opts)}`,
			headers: { Accept: listAccept(opts.format) },
			signal
		});
		return parseChanges(await res.text());
	},

	get(gvr: GVR, name: string, namespace?: string): Promise<KubeObject> {
		return callJson(objectPath(gvr, name, namespace));
	},

	apply(gvr: GVR, obj: KubeObject, opts: { force?: boolean } = {}): Promise<KubeObject> {
		const search = `?fieldManager=${FIELD_MANAGER}&force=${opts.force ? 'true' : 'false'}`;
		return callJson(objectPath(gvr, obj.metadata.name, obj.metadata.namespace), {
			method: 'PATCH',
			search,
			headers: { 'Content-Type': PATCH_CONTENT_TYPE.apply },
			body: JSON.stringify(obj)
		});
	},

	update(gvr: GVR, obj: KubeObject): Promise<KubeObject> {
		return callJson(objectPath(gvr, obj.metadata.name, obj.metadata.namespace), {
			method: 'PUT',
			search: `?fieldManager=${FIELD_MANAGER}`,
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(obj)
		});
	},

	patch(
		gvr: GVR,
		name: string,
		namespace: string | undefined,
		patch: unknown,
		type: PatchType,
		subresource?: string
	): Promise<KubeObject> {
		return callJson(objectPath(gvr, name, namespace, subresource), {
			method: 'PATCH',
			search: `?fieldManager=${FIELD_MANAGER}`,
			headers: { 'Content-Type': PATCH_CONTENT_TYPE[type] },
			body: JSON.stringify(patch)
		});
	},

	async delete(
		gvr: GVR,
		name: string,
		namespace?: string,
		opts: DeleteOptions = {}
	): Promise<void> {
		await call(objectPath(gvr, name, namespace), {
			method: 'DELETE',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				apiVersion: 'meta.k8s.io/v1',
				kind: 'DeleteOptions',
				propagationPolicy: opts.propagationPolicy ?? 'Background',
				...(opts.gracePeriodSeconds !== undefined
					? { gracePeriodSeconds: opts.gracePeriodSeconds }
					: {})
			})
		});
	},

	async permissions(namespace = 'default'): Promise<PermissionSet> {
		try {
			const review = await callJson<Parameters<typeof permissionsFrom>[0]>(
				'apis/authorization.k8s.io/v1/selfsubjectrulesreviews',
				{
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(rulesReviewBody(namespace))
				}
			);
			return permissionsFrom(review);
		} catch {
			// The right to create a SelfSubjectRulesReview is not universal. Not
			// knowing is no reason to hide everything: we let the apiserver
			// decide and surface the error if one comes back.
			return ALLOW_ALL;
		}
	},

	async *watch(gvr: GVR, opts: ListOptions, signal: AbortSignal): AsyncIterable<WatchEvent> {
		const search = new URLSearchParams({ path: collectionPath(gvr, opts.namespace) });
		if (opts.format) search.set('format', opts.format);
		if (opts.labelSelector) search.set('labelSelector', opts.labelSelector);
		if (opts.fieldSelector) search.set('fieldSelector', opts.fieldSelector);
		if (opts.resourceVersion) search.set('resourceVersion', opts.resourceVersion);

		for await (const msg of sseIterator(`/api/watch?${withContext(search)}`, signal)) {
			try {
				const raw = JSON.parse(msg.data) as { type: string; object?: KubeObject };
				if (raw.type === 'BOOKMARK') {
					yield {
						type: 'BOOKMARK',
						resourceVersion: raw.object?.metadata?.resourceVersion ?? ''
					};
				} else if (raw.type === 'ERROR') {
					const status = raw.object as unknown as { code?: number; reason?: string };
					yield { type: 'ERROR', code: status?.code ?? 0, reason: status?.reason ?? 'Error' };
				} else if (raw.object) {
					yield { type: raw.type as 'ADDED' | 'MODIFIED' | 'DELETED', object: raw.object };
				}
			} catch {
				// One unreadable line is an isolated incident; tearing down the
				// whole watch over it would be worse than skipping it.
			}
		}
	},

	async *logs(ref: PodRef, opts: LogOptions, signal: AbortSignal): AsyncIterable<string> {
		const search = new URLSearchParams({
			namespace: ref.namespace,
			pod: ref.pod,
			follow: String(opts.follow ?? true),
			tailLines: String(opts.tailLines ?? 500),
			timestamps: String(opts.timestamps ?? false)
		});
		if (opts.container ?? ref.container)
			search.set('container', (opts.container ?? ref.container)!);
		if (opts.sinceSeconds) search.set('sinceSeconds', String(opts.sinceSeconds));
		if (opts.previous) search.set('previous', 'true');

		for await (const msg of sseIterator(`/api/logs?${withContext(search)}`, signal, [
			'kube-error',
			'eof'
		])) {
			if (msg.event === 'eof') return;
			if (msg.event === 'kube-error') throw kubeErrorFrom(500, { message: msg.data });
			yield msg.data;
		}
	}
};
