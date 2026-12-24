import { Channel, invoke } from '@tauri-apps/api/core';
import { changesQuery, parseChanges } from '$lib/kube/changes';
import { discoverWith } from '$lib/kube/discovery';
import { collectionPath, listAccept, listQuery, objectPath } from '$lib/kube/path';
import { permissionsFrom, rulesReviewBody } from '$lib/kube/permissions';
import {
	ALLOW_ALL,
	type ContextCatalog,
	type KubeTransport,
	type PermissionSet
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
import { AsyncQueue } from './sse';

/**
 * Native transport.
 *
 * The Rust backend deliberately exposes a tiny surface: one generic request
 * command, plus two streaming commands. All knowledge of the Kubernetes model
 * (paths, Table API, discovery, permissions) stays in TypeScript, shared with
 * the web version. Adding a feature then requires no Rust change — and no
 * recompilation for four ABIs.
 */

type RawResponse = { status: number; body: string };

const PATCH_CONTENT_TYPE: Record<PatchType, string> = {
	merge: 'application/merge-patch+json',
	json: 'application/json-patch+json',
	strategic: 'application/strategic-merge-patch+json',
	apply: 'application/apply-patch+yaml'
};

const FIELD_MANAGER = 'guaita';

type RequestArgs = {
	method?: string;
	path: string;
	query?: string;
	body?: string;
	accept?: string;
	contentType?: string;
};

async function requestText(args: RequestArgs): Promise<string> {
	const res = await invoke<RawResponse>('k8s_request', {
		req: {
			method: args.method ?? 'GET',
			path: args.path,
			query: args.query ?? '',
			body: args.body ?? null,
			accept: args.accept ?? 'application/json',
			contentType: args.contentType ?? null
		}
	});

	if (res.status >= 400) {
		// A proxy on the way, or a dead aggregated API, answers in plain text.
		let body: unknown;
		try {
			body = JSON.parse(res.body);
		} catch {
			body = { message: res.body };
		}
		throw kubeErrorFrom(res.status, body);
	}
	return res.body;
}

async function request(args: RequestArgs): Promise<unknown> {
	const body = await requestText(args);
	return body ? JSON.parse(body) : null;
}

/**
 * How long a watch is asked to last, and how long after that it is given up on.
 *
 * Rust says nothing when the apiserver closes a stream, or when a phone changes
 * network under it: the view would read "live" over a list that stopped moving.
 * So the length is chosen here, and the end does not depend on being told.
 */
const WATCH_SECONDS = 240;
const WATCH_MARGIN_MS = 5_000;

export const tauriTransport: KubeTransport = {
	kind: 'tauri',

	async contexts(): Promise<ContextCatalog> {
		const [contexts, current] = await Promise.all([
			nativeContexts.list(),
			nativeContexts.current()
		]);
		return { contexts, current: current ?? undefined };
	},

	async useContext(name: string): Promise<void> {
		// Rust drops the cached client on the way through, so the next call
		// rebuilds it against the new context rather than reusing the old TLS
		// session and quietly reading the previous cluster.
		await nativeContexts.use(name);
	},

	discovery(): Promise<ApiResourceIndex> {
		return discoverWith((path, accept) => request({ path, accept }));
	},

	// The native bridge has no cancellation for one-shot calls; the caller's
	// signal is honoured by discarding the result, not by stopping the request.
	raw(path: string): Promise<unknown> {
		return request({ path });
	},

	list(gvr: GVR, opts: ListOptions = {}): Promise<TableResult | ListResult> {
		return request({
			path: collectionPath(gvr, opts.namespace),
			query: listQuery(opts),
			accept: listAccept(opts.format)
		}) as Promise<TableResult | ListResult>;
	},

	async changes(gvr: GVR, opts: ListOptions): Promise<WatchEvent[]> {
		return parseChanges(
			await requestText({
				path: collectionPath(gvr, opts.namespace),
				query: changesQuery(opts),
				accept: listAccept(opts.format)
			})
		);
	},

	get(gvr: GVR, name: string, namespace?: string): Promise<KubeObject> {
		return request({ path: objectPath(gvr, name, namespace) }) as Promise<KubeObject>;
	},

	apply(gvr: GVR, obj: KubeObject, opts: { force?: boolean } = {}): Promise<KubeObject> {
		return request({
			method: 'PATCH',
			path: objectPath(gvr, obj.metadata.name, obj.metadata.namespace),
			query: `fieldManager=${FIELD_MANAGER}&force=${opts.force ? 'true' : 'false'}`,
			contentType: PATCH_CONTENT_TYPE.apply,
			body: JSON.stringify(obj)
		}) as Promise<KubeObject>;
	},

	update(gvr: GVR, obj: KubeObject): Promise<KubeObject> {
		return request({
			method: 'PUT',
			path: objectPath(gvr, obj.metadata.name, obj.metadata.namespace),
			query: `fieldManager=${FIELD_MANAGER}`,
			contentType: 'application/json',
			body: JSON.stringify(obj)
		}) as Promise<KubeObject>;
	},

	patch(
		gvr: GVR,
		name: string,
		namespace: string | undefined,
		patch: unknown,
		type: PatchType,
		subresource?: string
	): Promise<KubeObject> {
		return request({
			method: 'PATCH',
			path: objectPath(gvr, name, namespace, subresource),
			query: `fieldManager=${FIELD_MANAGER}`,
			contentType: PATCH_CONTENT_TYPE[type],
			body: JSON.stringify(patch)
		}) as Promise<KubeObject>;
	},

	async delete(
		gvr: GVR,
		name: string,
		namespace?: string,
		opts: DeleteOptions = {}
	): Promise<void> {
		await request({
			method: 'DELETE',
			path: objectPath(gvr, name, namespace),
			contentType: 'application/json',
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
			const review = await request({
				method: 'POST',
				path: 'apis/authorization.k8s.io/v1/selfsubjectrulesreviews',
				contentType: 'application/json',
				body: JSON.stringify(rulesReviewBody(namespace))
			});
			return permissionsFrom(review as Parameters<typeof permissionsFrom>[0]);
		} catch {
			return ALLOW_ALL;
		}
	},

	async *watch(gvr: GVR, opts: ListOptions, signal: AbortSignal): AsyncIterable<WatchEvent> {
		const queue = new AsyncQueue<string>();
		const channel = new Channel<string>();
		channel.onmessage = (line) => queue.push(line);

		const id = await invoke<string>('k8s_watch_start', {
			path: collectionPath(gvr, opts.namespace),
			query: listQuery(opts, { timeoutSeconds: String(WATCH_SECONDS) }),
			accept: listAccept(opts.format),
			onEvent: channel
		});
		const overdue = setTimeout(() => queue.close(), WATCH_SECONDS * 1000 + WATCH_MARGIN_MS);

		// The stream lives on the Rust side: without this explicit stop,
		// leaving the view keeps a watch open against the apiserver for the
		// whole lifetime of the application.
		const stop = () => {
			void invoke('k8s_stream_stop', { id });
			queue.close();
		};
		signal.addEventListener('abort', stop, { once: true });

		try {
			for await (const line of queue) {
				const raw = JSON.parse(line) as { type: string; object?: KubeObject };
				if (raw.type === 'BOOKMARK') {
					yield { type: 'BOOKMARK', resourceVersion: raw.object?.metadata?.resourceVersion ?? '' };
				} else if (raw.type === 'ERROR') {
					const status = raw.object as unknown as { code?: number; reason?: string };
					yield { type: 'ERROR', code: status?.code ?? 0, reason: status?.reason ?? 'Error' };
				} else if (raw.object) {
					yield { type: raw.type as 'ADDED' | 'MODIFIED' | 'DELETED', object: raw.object };
				}
			}
		} finally {
			clearTimeout(overdue);
			signal.removeEventListener('abort', stop);
			void invoke('k8s_stream_stop', { id });
		}
	},

	async *logs(ref: PodRef, opts: LogOptions, signal: AbortSignal): AsyncIterable<string> {
		const queue = new AsyncQueue<string>();
		const channel = new Channel<string>();
		channel.onmessage = (line) => queue.push(line);

		const id = await invoke<string>('k8s_logs_start', {
			// `ref` is a reserved word in Rust: the command parameter is `pod_ref`,
			// which Tauri exposes to JavaScript as `podRef`.
			podRef: {
				namespace: ref.namespace,
				pod: ref.pod,
				container: opts.container ?? ref.container ?? null
			},
			opts: {
				follow: opts.follow ?? true,
				tailLines: opts.tailLines ?? 500,
				sinceSeconds: opts.sinceSeconds ?? null,
				previous: opts.previous ?? false,
				timestamps: opts.timestamps ?? false
			},
			onLine: channel
		});

		const stop = () => {
			void invoke('k8s_stream_stop', { id });
			queue.close();
		};
		signal.addEventListener('abort', stop, { once: true });

		try {
			yield* queue;
		} finally {
			signal.removeEventListener('abort', stop);
			void invoke('k8s_stream_stop', { id });
		}
	}
};

/* -------------------------------------------------------------------------
 * Context management.
 *
 * The native build owns its kubeconfig outright — imported by the user, stored
 * in the application's private directory — so the active context lives in Rust
 * and the client just names it. `nativeContexts` is the raw surface, used by
 * the Settings card that also imports and forgets a kubeconfig; the transport
 * methods below are the part the rest of the application talks to.
 * ------------------------------------------------------------------------- */

export type KubeContextInfo = {
	name: string;
	cluster: string;
	user: string;
	namespace?: string;
	/** Address this context dials, so the UI can show what it will try to reach. */
	server?: string;
};

/* -------------------------------------------------------------------------
 * Interactive exec, native only.
 *
 * The web build relays the apiserver's channel protocol through a WebSocket
 * proxy; kube-rs already speaks it, so the native side exchanges decoded text
 * instead and there is no framing to do here.
 * ------------------------------------------------------------------------- */

export type ExecFrame =
	{ kind: 'data'; text: string } | { kind: 'error'; text: string } | { kind: 'exit'; text: string };

export type ExecRequest = {
	namespace: string;
	pod: string;
	container?: string;
	command: string[];
};

export const nativeExec = {
	start: (req: ExecRequest, onFrame: (frame: ExecFrame) => void): Promise<string> => {
		const channel = new Channel<ExecFrame>();
		channel.onmessage = onFrame;
		return invoke<string>('k8s_exec_start', { req, onFrame: channel });
	},
	write: (id: string, data: string) => invoke<void>('k8s_exec_write', { id, data }),
	resize: (id: string, cols: number, rows: number) =>
		invoke<void>('k8s_exec_resize', { id, cols, rows }),
	stop: (id: string) => invoke<void>('k8s_exec_stop', { id })
};

export const nativeContexts = {
	list: () => invoke<KubeContextInfo[]>('kube_contexts'),
	current: () => invoke<string | null>('kube_current_context'),
	use: (name: string) => invoke<void>('kube_use_context', { name }),
	/** Imports a kubeconfig pasted or read from a file, and stores it. */
	import: (contents: string) => invoke<KubeContextInfo[]>('kube_import_config', { contents }),
	/** Drops the stored kubeconfig; the app falls back to system discovery. */
	forget: () => invoke<void>('kube_forget_config')
};
