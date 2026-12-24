import type {
	ApiResourceIndex,
	DeleteOptions,
	GVR,
	KubeObject,
	ListOptions,
	ListResult,
	LogOptions,
	PatchType,
	PodRef,
	TableResult,
	WatchEvent
} from './types';

/**
 * One entry of the active kubeconfig.
 *
 * `cluster` is what groups them: a kubeconfig routinely declares several
 * contexts against the same apiserver — a full-rights one and a read-only one,
 * or one per default namespace — and the interface presents the cluster first
 * and the contexts within it second.
 */
export type KubeContext = {
	name: string;
	/** Name of the `clusters[]` entry this context points at. */
	cluster: string;
	user?: string;
	/** Default namespace the context declares, if any. */
	namespace?: string;
	/**
	 * Address this context dials. Worth surfacing: on a phone the usual failure
	 * is not a bad credential but a LAN address that is simply not routable from
	 * wherever the handset currently is.
	 */
	server?: string;
};

export type ContextCatalog = {
	contexts: KubeContext[];
	/** Active context. Absent when the transport has nothing to choose from. */
	current?: string;
};

/** Where the toolbox lives. Addressed by label: pod names carry a rollout hash. */
export type ToolboxConfig = {
	namespace: string;
	selector: string;
	container?: string;
	shell: string;
};

export type SessionInfo = {
	identity: { username: string; groups: string[]; authenticated: boolean; displayName?: string };
	features: { impersonation: boolean; terminal: boolean; pairing: boolean };
	/** The user and groups the apiserver sees, prefixed. Null without impersonation. */
	actingAs?: { user?: string; groups: string[] } | null;
	toolbox: ToolboxConfig | null;
};

/** Nothing to switch between: one apiserver, decided outside the application. */
export const NO_CONTEXTS: ContextCatalog = { contexts: [] };

/**
 * The only place where the web app and the native app diverge.
 *
 * On the web the implementation hits the SvelteKit proxy; under Tauri it goes
 * through `invoke()` to kube-rs. The rest of the application only ever knows
 * this interface, obtained from the Svelte context (`getTransport()`).
 */
export interface KubeTransport {
	/** Transport name, for display and the rare conditional branch. */
	readonly kind: 'http' | 'tauri' | 'demo';

	/**
	 * Contexts this transport can reach, and which one it is using.
	 *
	 * Both sides have the notion, for different reasons: the native build owns
	 * a kubeconfig outright, the web build is handed one by its deployment. The
	 * interface hides which — a cluster picker should not have to know whether
	 * the switch happens in Rust or in a request header.
	 */
	contexts(): Promise<ContextCatalog>;

	/**
	 * Switches context. Every later call goes to the new cluster.
	 *
	 * Deliberately not a per-call parameter. A context switch invalidates
	 * discovery, the namespace list, the permission set and every open watch;
	 * making it ambient forces that reset to happen in one place instead of
	 * being forgotten at one call site out of thirty.
	 */
	useContext(name: string): Promise<void>;

	/**
	 * Who the user is and what the deployment enabled. Absent on the native
	 * side, which has no server to ask: it holds the credential itself.
	 */
	session?(): Promise<SessionInfo | undefined>;

	/** Index of available GVKs and allowed verbs. Cached by the caller. */
	discovery(): Promise<ApiResourceIndex>;

	/** Aborting drops the answer; over HTTP it also stops the download. */
	list(gvr: GVR, opts?: ListOptions, signal?: AbortSignal): Promise<TableResult | ListResult>;

	/**
	 * What moved in a collection since `opts.resourceVersion`, as whole objects.
	 *
	 * For a view that polls. Listing three hundred pods again to learn that two
	 * of them changed is most of what a phone would download in a day.
	 *
	 * All or nothing: it resolves with every change up to now, or throws
	 * (`Expired` when the version is too old) and the caller lists again. A
	 * partial answer would read exactly like "nothing changed".
	 */
	changes(gvr: GVR, opts: ListOptions, signal?: AbortSignal): Promise<WatchEvent[]>;
	get(gvr: GVR, name: string, namespace?: string): Promise<KubeObject>;

	/** Server-Side Apply. `force` is never implicit: see ApplyConflict. */
	apply(gvr: GVR, obj: KubeObject, opts?: { force?: boolean }): Promise<KubeObject>;

	/**
	 * Replaces the object outright — what `kubectl edit` does on save.
	 *
	 * Deliberately not `apply` for the YAML editor, even though SSA is the more
	 * modern verb. Applying an object read back from the server declares that
	 * *every* field in it is Guaita's intent, which takes ownership away from
	 * whoever set them — Flux, a controller, the scheduler. Editing one line of
	 * a Deployment would make this application the owner of its whole spec, and
	 * the damage would only surface the next time the real owner tried to
	 * change something.
	 *
	 * A PUT carrying the object's `resourceVersion` leaves ownership alone and
	 * gets optimistic concurrency for free: the apiserver rejects it with 409
	 * if anyone else wrote in the meantime, rather than silently discarding
	 * their change.
	 */
	update(gvr: GVR, obj: KubeObject): Promise<KubeObject>;

	patch(
		gvr: GVR,
		name: string,
		namespace: string | undefined,
		patch: unknown,
		type: PatchType,
		subresource?: string
	): Promise<KubeObject>;

	delete(gvr: GVR, name: string, namespace?: string, opts?: DeleteOptions): Promise<void>;

	/**
	 * Verbs the current user is allowed in a namespace, via
	 * SelfSubjectRulesReview: one request for the whole namespace rather than
	 * N SelfSubjectAccessReview calls.
	 */
	permissions(namespace?: string): Promise<PermissionSet>;

	watch(gvr: GVR, opts: ListOptions, signal: AbortSignal): AsyncIterable<WatchEvent>;

	logs(ref: PodRef, opts: LogOptions, signal: AbortSignal): AsyncIterable<string>;

	/**
	 * Escape hatch for subresources the typed methods do not model — the kubelet
	 * stats summary being the one that matters today. Deliberately narrow: a
	 * general-purpose request method here would make the typed surface above
	 * decorative.
	 */
	raw(path: string, signal?: AbortSignal): Promise<unknown>;
}

/**
 * Flattened result of a SelfSubjectRulesReview: `allows(verb, gvr)` answers
 * without a round trip, so every table row can decide for itself.
 */
export interface PermissionSet {
	allows(verb: string, gvr: GVR): boolean;
}

/** Allows everything: used when the rules review fails or does not apply. */
export const ALLOW_ALL: PermissionSet = { allows: () => true };
