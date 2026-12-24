import { changesQuery, parseChanges } from '$lib/kube/changes';
import { discoverWith } from '$lib/kube/discovery';
import { collectionPath, listAccept, listQuery, objectPath } from '$lib/kube/path';
import { permissionsFrom, rulesReviewBody, type ResourceRule } from '$lib/kube/permissions';
import type { ContextCatalog, KubeTransport, SessionInfo } from '$lib/kube/transport';
import {
	KubeError,
	kubeErrorFrom,
	type GVR,
	type KubeObject,
	type ListOptions,
	type PatchType,
	type WatchEvent
} from '$lib/kube/types';
import { DemoApiserver, type ApiRequest, type Caller } from './apiserver';
import { openHarbour, openLighthouse, type DemoCluster } from './cluster';

/**
 * The third transport: a cluster that is not there.
 *
 * It builds the same requests as the web one and hands them to an apiserver in
 * memory. No request leaves the page, which is also why it works with no
 * cluster, no account and no server.
 */

const VISITOR: ResourceRule[] = [
	{
		verbs: ['get', 'list', 'watch'],
		apiGroups: ['', 'apps', 'batch', 'networking.k8s.io'],
		resources: [
			'pods',
			'pods/log',
			'services',
			'configmaps',
			'events',
			'namespaces',
			'deployments',
			'replicasets',
			'jobs',
			'cronjobs',
			'ingresses'
		]
	}
];

const CONTEXTS = [
	{ name: 'harbour', cluster: 'harbour', user: 'operator', server: 'https://192.0.2.10:6443' },
	{
		name: 'harbour-visitor',
		cluster: 'harbour',
		user: 'visitor',
		server: 'https://192.0.2.10:6443'
	},
	{
		name: 'lighthouse',
		cluster: 'lighthouse',
		user: 'operator',
		server: 'https://198.51.100.7:6443'
	},
	{
		name: 'breakwater',
		cluster: 'breakwater',
		user: 'operator',
		server: 'https://203.0.113.9:6443'
	}
];

const PATCH_TYPES: Record<PatchType, string> = {
	merge: 'application/merge-patch+json',
	json: 'application/json-patch+json',
	strategic: 'application/strategic-merge-patch+json',
	apply: 'application/apply-patch+yaml'
};

export type DemoTransport = KubeTransport & {
	readonly kind: 'demo';
	/** The cluster behind the active context, or nothing when it cannot be reached. */
	cluster(): DemoCluster | undefined;
};

export function createDemoTransport(options: { delay?: number; now?: number } = {}): DemoTransport {
	const { delay = 70, now } = options;
	const clusters = new Map<string, DemoCluster>();
	let current = CONTEXTS[0];

	function cluster(): DemoCluster | undefined {
		if (current.cluster === 'breakwater') return undefined;
		let found = clusters.get(current.cluster);
		if (!found) {
			found = current.cluster === 'harbour' ? openHarbour(now) : openLighthouse(now);
			clusters.set(current.cluster, found);
		}
		// With a clock of its own, a test decides when time passes.
		if (now === undefined) found.run();
		return found;
	}

	async function server(): Promise<DemoApiserver> {
		// Long enough to see that something is being asked for.
		if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
		const found = cluster();
		if (!found) {
			throw new KubeError(
				502,
				'Unreachable',
				`Get "${current.server}/api": dial tcp ${new URL(current.server).host}: connect: no route to host`
			);
		}
		const caller: Caller = {
			user: current.user,
			rules: current.user === 'visitor' ? VISITOR : undefined
		};
		return new DemoApiserver(found, caller);
	}

	async function call<T>(request: ApiRequest): Promise<T> {
		const { status, body } = (await server()).handle(request);
		if (status >= 400) throw kubeErrorFrom(status, body);
		// What crosses a network is a copy: a view must not share the cluster's objects.
		return structuredClone(body) as T;
	}

	/** Refusals raised while a stream opens carry the same status as the rest. */
	async function* typed<T>(stream: AsyncIterable<T>): AsyncGenerator<T> {
		try {
			yield* stream;
		} catch (e) {
			const refusal = e as { code?: number; message: string; response?: { body: unknown } };
			throw refusal.response ? kubeErrorFrom(refusal.code!, refusal.response.body) : e;
		}
	}

	return {
		kind: 'demo',
		cluster,

		async contexts(): Promise<ContextCatalog> {
			return { contexts: CONTEXTS, current: current.name };
		},

		async useContext(name) {
			clusters.get(current.cluster)?.stop();
			current = CONTEXTS.find((c) => c.name === name) ?? CONTEXTS[0];
		},

		async session(): Promise<SessionInfo> {
			return {
				identity: { username: current.user, groups: ['demo'], authenticated: true },
				features: { impersonation: false, terminal: false, pairing: false },
				actingAs: null,
				toolbox: null
			};
		},

		discovery: () => discoverWith((path, accept) => call({ path, accept })),
		raw: (path) => call({ path }),

		list: (gvr: GVR, opts: ListOptions = {}) =>
			call({
				path: collectionPath(gvr, opts.namespace),
				search: new URLSearchParams(listQuery(opts)),
				accept: listAccept(opts.format)
			}),

		async changes(gvr, opts) {
			const { status, body } = (await server()).handle({
				path: collectionPath(gvr, opts.namespace),
				search: new URLSearchParams(changesQuery(opts)),
				accept: listAccept(opts.format)
			});
			if (status >= 400) throw kubeErrorFrom(status, body);
			return parseChanges(body as string);
		},

		get: (gvr, name, namespace) => call({ path: objectPath(gvr, name, namespace) }),

		apply: (gvr, obj) =>
			call({
				method: 'PATCH',
				path: objectPath(gvr, obj.metadata.name, obj.metadata.namespace),
				contentType: PATCH_TYPES.apply,
				body: obj
			}),

		update: (gvr, obj: KubeObject) =>
			call({
				method: 'PUT',
				path: objectPath(gvr, obj.metadata.name, obj.metadata.namespace),
				body: obj
			}),

		patch: (gvr, name, namespace, patch, type, subresource) =>
			call({
				method: 'PATCH',
				path: objectPath(gvr, name, namespace, subresource),
				contentType: PATCH_TYPES[type],
				body: patch
			}),

		async delete(gvr, name, namespace) {
			await call({ method: 'DELETE', path: objectPath(gvr, name, namespace) });
		},

		async permissions(namespace = 'default') {
			return permissionsFrom(
				await call({
					method: 'POST',
					path: 'apis/authorization.k8s.io/v1/selfsubjectrulesreviews',
					body: rulesReviewBody(namespace)
				})
			);
		},

		async *watch(gvr, opts, signal): AsyncIterable<WatchEvent> {
			const events = (await server()).watch(
				{
					path: collectionPath(gvr, opts.namespace),
					search: new URLSearchParams(listQuery({ ...opts, limit: undefined })),
					accept: listAccept(opts.format)
				},
				signal
			);
			for await (const { type, object } of typed(events)) {
				const body = structuredClone(object) as KubeObject & { code: number; reason: string };
				if (type === 'BOOKMARK') {
					yield { type, resourceVersion: body.metadata.resourceVersion ?? '' };
				} else if (type === 'ERROR') {
					yield { type, code: body.code, reason: body.reason };
				} else {
					yield { type: type as 'ADDED' | 'MODIFIED' | 'DELETED', object: body };
				}
			}
		},

		async *logs(ref, opts, signal) {
			yield* typed((await server()).logs(ref, { follow: true, ...opts }, signal));
		}
	};
}
