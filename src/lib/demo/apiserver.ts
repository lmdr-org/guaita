import { quantity } from '$lib/kube/format';
import type { ResourceRule } from '$lib/kube/permissions';
import type { KubeObject, LogOptions, PodRef } from '$lib/kube/types';
import type { DemoCluster } from './cluster';
import { kindKey, type DemoKind } from './kinds';
import { linesBetween, logOf } from './logs';
import type { Change } from './store';

/**
 * The part of the Kubernetes API this application speaks, answered in memory.
 *
 * Requests come in as method, path and headers, and answers go out as the
 * status and body a real apiserver would send. It sits under the transport and
 * not beside it, so everything above — discovery, tables, watches, conflicts,
 * refusals — runs the code that talks to a real cluster.
 */

export type ApiRequest = {
	method?: string;
	/** Without the leading slash: `api/v1/pods`. */
	path: string;
	search?: URLSearchParams;
	accept?: string;
	contentType?: string;
	body?: unknown;
};

export type ApiResponse = { status: number; body: unknown };

export type RawEvent = { type: string; object: unknown };

/** Who is asking. Without rules, a cluster administrator. */
export type Caller = { user: string; rules?: ResourceRule[] };

const ALL_RULES: ResourceRule[] = [{ verbs: ['*'], apiGroups: ['*'], resources: ['*'] }];
const VERBS = ['create', 'delete', 'deletecollection', 'get', 'list', 'patch', 'update', 'watch'];
const NO_STATUS = new Set(['ConfigMap', 'Secret', 'Event', 'StorageClass', 'ServiceAccount']);

class Refusal extends Error {
	constructor(
		readonly code: number,
		readonly reason: string,
		message: string
	) {
		super(message);
	}

	get response(): ApiResponse {
		return {
			status: this.code,
			body: {
				kind: 'Status',
				apiVersion: 'v1',
				metadata: {},
				status: 'Failure',
				message: this.message,
				reason: this.reason,
				code: this.code
			}
		};
	}
}

const qualified = (kind: DemoKind) =>
	kind.group ? `${kind.resource}.${kind.group}` : kind.resource;
const versionOf = (kind: DemoKind) => (kind.group ? `${kind.group}/${kind.version}` : kind.version);

type Format = 'table' | 'metadata' | 'object';
const formatOf = (accept = ''): Format =>
	accept.includes('as=Table')
		? 'table'
		: accept.includes('as=PartialObjectMetadataList')
			? 'metadata'
			: 'object';

type Target = { kind: DemoKind; namespace?: string; name?: string; subresource?: string };

export class DemoApiserver {
	readonly cluster: DemoCluster;
	#caller: Caller;

	constructor(cluster: DemoCluster, caller: Caller = { user: 'operator' }) {
		this.cluster = cluster;
		this.#caller = caller;
	}

	handle(request: ApiRequest): ApiResponse {
		try {
			return { status: 200, body: this.#answer(request) };
		} catch (e) {
			if (e instanceof Refusal) return e.response;
			throw e;
		}
	}

	#answer(request: ApiRequest): unknown {
		const { method = 'GET', path } = request;
		if (path === 'api') return { kind: 'APIVersions', versions: ['v1'] };
		if (path === 'apis') return this.#groups();
		if (path === 'version') return { major: '1', minor: '34', gitVersion: 'v1.34.2' };
		if (/^(api\/v1|apis\/[^/]+\/[^/]+)$/.test(path)) return this.#resources(path);
		if (path.startsWith('apis/authorization.k8s.io/v1/')) return this.#review(path, request.body);

		const stats = /^api\/v1\/nodes\/([^/]+)\/proxy\/stats\/summary$/.exec(path);
		if (stats) return this.#kubelet(stats[1]);

		const target = this.#target(path);
		if (method === 'GET') {
			if (target.name) return this.#get(target);
			return request.search?.get('watch') === 'true'
				? this.#changes(target, request)
				: this.#list(target, request);
		}
		if (method === 'PUT') return this.#put(target, request.body as KubeObject);
		if (method === 'PATCH') return this.#patch(target, request);
		if (method === 'DELETE') return this.#delete(target);
		throw new Refusal(
			405,
			'MethodNotAllowed',
			'the server does not allow this method on the requested resource'
		);
	}

	/* ------------------------------------------------------- discovery */

	#groups() {
		const groups = new Map<string, string>();
		for (const kind of this.cluster.kinds) if (kind.group) groups.set(kind.group, kind.version);
		return {
			kind: 'APIGroupList',
			groups: [...groups].map(([name, version]) => {
				const served = { groupVersion: `${name}/${version}`, version };
				return { name, versions: [served], preferredVersion: served };
			})
		};
	}

	#resources(path: string) {
		const groupVersion = path === 'api/v1' ? 'v1' : path.slice('apis/'.length);
		const kinds = this.cluster.kinds.filter((k) => versionOf(k) === groupVersion);
		if (!kinds.length) this.#notFound();
		return {
			kind: 'APIResourceList',
			groupVersion,
			resources: kinds.map((k) => ({
				name: k.resource,
				singularName: k.kind.toLowerCase(),
				namespaced: k.namespaced,
				kind: k.kind,
				verbs: k.readOnly ? ['get', 'list', 'watch'] : VERBS,
				...(k.shortNames ? { shortNames: k.shortNames } : {})
			}))
		};
	}

	#notFound(): never {
		throw new Refusal(404, 'NotFound', 'the server could not find the requested resource');
	}

	#target(path: string): Target {
		const parts = path.split('/').map(decodeURIComponent);
		const [group, version] = parts[0] === 'api' ? ['', parts[1]] : [parts[1], parts[2]];
		let rest = parts.slice(parts[0] === 'api' ? 2 : 3);
		let namespace: string | undefined;
		if (rest[0] === 'namespaces' && rest.length > 2) {
			namespace = rest[1];
			rest = rest.slice(2);
		}
		const kind = this.cluster.kind(group, rest[0]);
		if (!kind || kind.version !== version) this.#notFound();
		return { kind, namespace, name: rest[1], subresource: rest[2] };
	}

	/* ---------------------------------------------------------- access */

	#review(path: string, body: unknown): unknown {
		const spec = (body as { spec?: Record<string, never> })?.spec ?? {};
		if (path.endsWith('/selfsubjectrulesreviews')) {
			return {
				spec,
				status: { resourceRules: this.#caller.rules ?? ALL_RULES, nonResourceRules: [] }
			};
		}
		if (path.endsWith('/selfsubjectaccessreviews')) {
			const {
				verb,
				group = '',
				resource
			} = (spec as { resourceAttributes?: Record<string, string> }).resourceAttributes ?? {};
			return { spec, status: { allowed: this.#may(verb, group, resource) } };
		}
		this.#notFound();
	}

	#may(verb: string, group: string, resource: string): boolean {
		const fits = (list: string[] | undefined, value: string) =>
			!!list?.some((v) => v === '*' || v === value);
		return (this.#caller.rules ?? ALL_RULES).some(
			(r) => fits(r.verbs, verb) && fits(r.apiGroups, group) && fits(r.resources, resource)
		);
	}

	#allow(verb: string, { kind, namespace, name }: Target, resource = kind.resource): void {
		if (this.#may(verb, kind.group, resource)) return;
		const what = name ? `${qualified(kind)} "${name}"` : qualified(kind);
		const where = namespace ? `in the namespace "${namespace}"` : 'at the cluster scope';
		throw new Refusal(
			403,
			'Forbidden',
			`${what} is forbidden: User "${this.#caller.user}" cannot ${verb} resource "${resource}" in API group "${kind.group}" ${where}`
		);
	}

	/* ------------------------------------------------------------ read */

	#find(target: Target): KubeObject {
		const { kind, namespace, name } = target;
		const found = this.cluster
			.list(kind, namespace)
			.find((o) => o.metadata.name === name && o.metadata.namespace === namespace);
		if (found) return found;
		throw new Refusal(404, 'NotFound', `${qualified(kind)} "${name}" not found`);
	}

	#get(target: Target): KubeObject {
		this.#allow('get', target);
		return { apiVersion: versionOf(target.kind), kind: target.kind.kind, ...this.#find(target) };
	}

	#list(target: Target, { search = new URLSearchParams(), accept }: ApiRequest): unknown {
		this.#allow('list', target);
		const { kind, namespace } = target;
		const selected = this.cluster.list(kind, namespace).filter(selector(search));
		selected.sort(
			(a, b) =>
				(a.metadata.namespace ?? '').localeCompare(b.metadata.namespace ?? '') ||
				a.metadata.name.localeCompare(b.metadata.name)
		);
		const from = Number(search.get('continue') ?? 0);
		const limit = Number(search.get('limit') ?? 0) || selected.length;
		const page = selected.slice(from, from + limit);
		const left = selected.length - from - page.length;
		const metadata = {
			resourceVersion: String(this.cluster.store.version),
			...(left > 0 ? { continue: String(from + limit), remainingItemCount: left } : {})
		};
		const format = formatOf(accept);
		if (format === 'table') return this.#table(kind, page, metadata);
		if (format === 'metadata') {
			return {
				kind: 'PartialObjectMetadataList',
				apiVersion: 'meta.k8s.io/v1',
				metadata,
				items: page.map((o) => ({ metadata: o.metadata }))
			};
		}
		return {
			kind: `${kind.kind}List`,
			apiVersion: versionOf(kind),
			metadata,
			// As on the wire: the kind is on the list and not on its items.
			items: page.map(({ kind: _kind, apiVersion: _version, ...item }) => item)
		};
	}

	#table(kind: DemoKind, objects: KubeObject[], metadata: object) {
		return {
			kind: 'Table',
			apiVersion: 'meta.k8s.io/v1',
			metadata,
			columnDefinitions: kind.columns,
			rows: objects.map((o) => ({
				cells: kind.cells(o, this.cluster.now),
				object: {
					kind: 'PartialObjectMetadata',
					apiVersion: 'meta.k8s.io/v1',
					metadata: o.metadata
				}
			}))
		};
	}

	/** The kubelet's own summary: the only place disk usage is found. */
	#kubelet(name: string): unknown {
		const kind = this.cluster.kind('', 'nodes')!;
		this.#allow('get', { kind, name }, 'nodes/proxy');
		const node = this.#find({ kind, name });
		const capacityBytes = quantity(node.status.capacity['ephemeral-storage']);
		const share = 0.31 + ((name.length * 37 + name.charCodeAt(0)) % 40) / 100;
		return {
			node: { nodeName: name, fs: { capacityBytes, usedBytes: Math.round(capacityBytes * share) } }
		};
	}

	/* ----------------------------------------------------------- write */

	#put(target: Target, body: KubeObject): KubeObject {
		this.#allow('update', target);
		const current = this.#find(target);
		const sent = body?.metadata?.resourceVersion;
		if (sent && sent !== current.metadata.resourceVersion) {
			throw new Refusal(
				409,
				'Conflict',
				`Operation cannot be fulfilled on ${qualified(target.kind)} "${target.name}": the object has been modified; please apply your changes to the latest version and try again`
			);
		}
		return this.#write(target, current, structuredClone(body));
	}

	#patch(target: Target, { contentType = '', body }: ApiRequest): KubeObject {
		const { kind, name, subresource } = target;
		this.#allow('patch', target, subresource ? `${kind.resource}/${subresource}` : kind.resource);
		if (contentType.includes('json-patch') || contentType.includes('apply-patch')) {
			throw new Refusal(415, 'UnsupportedMediaType', 'the demo does not take this kind of patch');
		}
		const current = this.#find(target);
		if (subresource === 'scale') {
			const replicas = (body as { spec?: { replicas?: number } })?.spec?.replicas;
			const next = structuredClone(current);
			next.spec.replicas = replicas;
			this.#write(target, current, next);
			return {
				kind: 'Scale',
				apiVersion: 'autoscaling/v1',
				metadata: { name: name! },
				spec: { replicas }
			};
		}
		return this.#write(
			target,
			current,
			merge(current, body, contentType.includes('strategic')) as KubeObject
		);
	}

	#write(target: Target, current: KubeObject, next: KubeObject): KubeObject {
		const { kind } = target;
		next.metadata = {
			...next.metadata,
			name: current.metadata.name,
			namespace: current.metadata.namespace
		};
		if (!NO_STATUS.has(kind.kind)) next.status = current.status;
		const problem = invalid(kind.kind, current, next);
		if (problem) {
			throw new Refusal(
				422,
				'Invalid',
				`${kind.kind}${kind.group ? `.${kind.group}` : ''} "${target.name}" is invalid: ${problem}`
			);
		}
		const generation = current.metadata.generation as number | undefined;
		const moved = JSON.stringify(next.spec) !== JSON.stringify(current.spec);
		(next.metadata as Record<string, unknown>).generation = moved
			? (generation ?? 1) + 1
			: generation;
		return this.cluster.store.put(kindKey(kind), next);
	}

	#delete(target: Target): unknown {
		this.#allow('delete', target);
		const object = this.#find(target);
		const { store, controllers } = this.cluster;
		if (target.kind.kind === 'Namespace') {
			for (const kind of this.cluster.kinds) {
				if (!kind.namespaced || kind.group === 'metrics.k8s.io') continue;
				for (const o of store.list(kindKey(kind), target.name)) store.remove(kindKey(kind), o);
			}
		}
		controllers.delete(kindKey(target.kind), object);
		return { kind: 'Status', apiVersion: 'v1', status: 'Success' };
	}

	/* --------------------------------------------------------- streams */

	/** What a watch would send, given who asks and for what. */
	#follower(target: Target, { search = new URLSearchParams(), accept }: Partial<ApiRequest>) {
		this.#allow('watch', target);
		const { kind, namespace } = target;
		const fits = selector(search);
		const format = formatOf(accept);
		const shape = (object: KubeObject): unknown =>
			format === 'table'
				? this.#table(kind, [object], { resourceVersion: object.metadata.resourceVersion })
				: format === 'metadata'
					? { metadata: object.metadata }
					: { ...object, kind: kind.kind, apiVersion: versionOf(kind) };
		return (change: Change): RawEvent | undefined =>
			change.kind === kindKey(kind) &&
			(!namespace || change.object.metadata.namespace === namespace) &&
			fits(change.object)
				? { type: change.type, object: shape(change.object) }
				: undefined;
	}

	#tooOld = (version: number): RawEvent => ({
		type: 'ERROR',
		object: new Refusal(410, 'Expired', `too old resource version: ${version}`).response.body
	});

	/** A watch that ends at once: every change so far, one JSON event per line. */
	#changes(target: Target, request: ApiRequest): string {
		const event = this.#follower(target, request);
		const { store } = this.cluster;
		const seen = Number(request.search?.get('resourceVersion') || store.version);
		const bookmark = { metadata: { resourceVersion: String(store.version) } };
		const events = store.since(seen)?.map(event).filter(Boolean) ?? [this.#tooOld(seen)];
		return [...events, { type: 'BOOKMARK', object: bookmark }]
			.map((e) => JSON.stringify(e))
			.join('\n');
	}

	async *watch(
		request: Pick<ApiRequest, 'path' | 'search' | 'accept'>,
		signal: AbortSignal
	): AsyncGenerator<RawEvent> {
		const event = this.#follower(this.#target(request.path), request);
		const { store } = this.cluster;
		let seen = Number(request.search?.get('resourceVersion') || store.version);
		while (!signal.aborted) {
			const changes = store.since(seen);
			if (!changes) {
				yield this.#tooOld(seen);
				return;
			}
			for (const change of changes) {
				seen = change.version;
				const sent = event(change);
				if (sent) yield sent;
				if (signal.aborted) return;
			}
			if (changes.length) {
				yield { type: 'BOOKMARK', object: { metadata: { resourceVersion: String(seen) } } };
			}
			// Something was written while the reader was busy with the last event:
			// waiting now would hold it back until the next one.
			if (store.version > seen) continue;
			await new Promise<void>((resolve) => {
				const done = () => {
					off();
					signal.removeEventListener('abort', done);
					resolve();
				};
				const off = store.onChange(done);
				signal.addEventListener('abort', done, { once: true });
			});
		}
	}

	async *logs(ref: PodRef, options: LogOptions, signal: AbortSignal): AsyncGenerator<string> {
		const kind = this.cluster.kind('', 'pods')!;
		const target = { kind, namespace: ref.namespace, name: ref.pod };
		this.#allow('get', target, 'pods/log');
		const pod = this.#find(target);
		const container = options.container ?? ref.container ?? pod.spec.containers[0].name;
		const log = logOf(pod, container, {
			previous: options.previous,
			tail: options.tailLines ?? 500,
			since: options.sinceSeconds,
			now: this.cluster.now
		});
		if ('refused' in log) throw new Refusal(400, 'BadRequest', log.refused);
		const print = ({ at, text }: { at: number; text: string }) =>
			options.timestamps ? `${new Date(at).toISOString()} ${text}` : text;
		for (const line of log.lines) yield print(line);

		let from = this.cluster.now + 1;
		while (options.follow && log.live && !signal.aborted) {
			await new Promise<void>((resolve) => {
				const timer = setTimeout(done, 1000);
				function done() {
					clearTimeout(timer);
					signal.removeEventListener('abort', done);
					resolve();
				}
				signal.addEventListener('abort', done, { once: true });
			});
			const alive = this.cluster.store.get('/pods', ref.namespace, ref.pod);
			if (signal.aborted || !alive) return;
			const to = this.cluster.now;
			for (const line of linesBetween(pod, container, from, to)) yield print(line);
			from = to + 1;
		}
	}
}

/* ------------------------------------------------------------- helpers */

/** Merge patch, and the one thing a strategic patch adds: lists keyed by name. */
function merge(target: unknown, patch: unknown, strategic: boolean): unknown {
	if (Array.isArray(patch)) {
		const named = (list: unknown[]): list is Array<{ name: string }> =>
			list.every((i) => typeof (i as { name?: unknown })?.name === 'string');
		if (!strategic || !Array.isArray(target) || !named(patch) || !named(target)) return patch;
		const out: unknown[] = target.map((item) => {
			const change = patch.find((p) => p.name === item.name);
			return change ? merge(item, change, strategic) : item;
		});
		return out.concat(patch.filter((p) => !target.some((t) => t.name === p.name)));
	}
	if (patch === null || typeof patch !== 'object') return patch;
	const out: Record<string, unknown> =
		target && typeof target === 'object' && !Array.isArray(target)
			? { ...(target as Record<string, unknown>) }
			: {};
	for (const [key, value] of Object.entries(patch)) {
		if (value === null) delete out[key];
		else out[key] = merge(out[key], value, strategic);
	}
	return out;
}

/** The label and field selectors of a request, as one predicate. */
function selector(search: URLSearchParams): (object: KubeObject) => boolean {
	const terms = (text: string | null) => (text ?? '').split(/,(?![^(]*\))/).filter(Boolean);
	const labels = terms(search.get('labelSelector')).map((term) => {
		const set = /^(\S+)\s+(in|notin)\s+\(([^)]*)\)$/.exec(term.trim());
		if (set) {
			const values = set[3].split(',').map((v) => v.trim());
			return { key: set[1], test: (v?: string) => values.includes(v ?? '') === (set[2] === 'in') };
		}
		const pair = /^([^=!]+)(!=|==?)(.*)$/.exec(term.trim());
		if (pair) return { key: pair[1], test: (v?: string) => (v === pair[3]) === (pair[2] !== '!=') };
		return { key: term.trim(), test: (v?: string) => v !== undefined };
	});
	const fields = terms(search.get('fieldSelector')).map((term) => {
		const [, path, op, value] = /^([^=!]+)(!=|==?)(.*)$/.exec(term) ?? [];
		return { path: path?.split('.') ?? [], equal: op !== '!=', value };
	});
	return (object) =>
		labels.every(({ key, test }) => test(object.metadata.labels?.[key])) &&
		fields.every(({ path, equal, value }) => {
			const found = path.reduce<unknown>(
				(o, key) => (o as Record<string, unknown> | undefined)?.[key],
				object
			);
			return (String(found ?? '') === value) === equal;
		});
}

const QUANTITY = /^[0-9]+(\.[0-9]+)?(m|k|Ki|M|Mi|G|Gi|T|Ti)?$/;

/** The mistakes one makes with a thumb, refused in the apiserver's own words. */
function invalid(kind: string, current: KubeObject, next: KubeObject): string | undefined {
	const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
	if (kind === 'PersistentVolumeClaim') {
		const frozen = ({ resources: _resources, ...spec }: Record<string, unknown>) => spec;
		if (!same(frozen(current.spec), frozen(next.spec ?? {}))) {
			return 'spec: Forbidden: spec is immutable after creation except resources.requests and volumeAttributesClassName for bound claims';
		}
	}
	const pod = kind === 'Pod' ? next.spec : next.spec?.template?.spec;
	if (!pod) return undefined;
	if (kind === 'Pod') {
		const frozen = (spec: KubeObject['spec']) => ({
			...spec,
			containers: spec.containers?.map((c: object) => ({ ...c, image: '' }))
		});
		if (!same(frozen(current.spec), frozen(next.spec))) {
			return 'spec: Forbidden: pod updates may not change fields other than `spec.containers[*].image`';
		}
	}
	if (['Deployment', 'StatefulSet', 'DaemonSet'].includes(kind)) {
		if (!same(current.spec.selector, next.spec.selector)) {
			return 'spec.selector: Invalid value: field is immutable';
		}
		const replicas = next.spec.replicas ?? 1;
		if (!Number.isInteger(replicas) || replicas < 0) {
			return `spec.replicas: Invalid value: ${JSON.stringify(replicas)}: must be greater than or equal to 0`;
		}
	}
	for (const [i, container] of (pod.containers ?? []).entries()) {
		const at = kind === 'Pod' ? `spec.containers[${i}]` : `spec.template.spec.containers[${i}]`;
		if (!container.image) return `${at}.image: Required value`;
		const { requests = {}, limits = {} } = container.resources ?? {};
		for (const [field, amounts] of Object.entries({ requests, limits })) {
			for (const [resource, amount] of Object.entries(amounts as Record<string, unknown>)) {
				if (QUANTITY.test(String(amount))) continue;
				return `${at}.resources.${field}.${resource}: Invalid value: "${amount}": quantities must match the regular expression '^([+-]?[0-9.]+)([eEinumkKMGTP]*[-+]?[0-9]*)$'`;
			}
		}
		for (const resource of Object.keys(limits)) {
			if (quantity(requests[resource]) > quantity(limits[resource])) {
				return `${at}.resources.requests: Invalid value: "${requests[resource]}": must be less than or equal to ${resource} limit of ${limits[resource]}`;
			}
		}
	}
	return undefined;
}
