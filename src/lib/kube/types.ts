/**
 * Kubernetes domain types, shared by both transports.
 *
 * This file — and everything under `src/lib/kube/` — never imports `$app/*` or
 * `@tauri-apps/api`. That rule is the only thing keeping the web app and the
 * native app from drifting into two codebases.
 */

/** Group / Version / Resource: how the apiserver is actually addressed. */
export type GVR = {
	/** Empty for the core group (`/api/v1`). */
	group: string;
	version: string;
	/** Lowercase plural: `pods`, `deployments`, `kustomizations`. */
	resource: string;
};

export type ObjectMeta = {
	name: string;
	namespace?: string;
	uid?: string;
	resourceVersion?: string;
	generation?: number;
	creationTimestamp?: string;
	deletionTimestamp?: string;
	labels?: Record<string, string>;
	annotations?: Record<string, string>;
	ownerReferences?: Array<{ kind: string; name: string; uid: string; controller?: boolean }>;
};

export type KubeObject = {
	apiVersion?: string;
	kind?: string;
	metadata: ObjectMeta;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	[key: string]: any;
};

export type ListResult = {
	apiVersion?: string;
	kind?: string;
	metadata?: { resourceVersion?: string; continue?: string; remainingItemCount?: number };
	items: KubeObject[];
};

/* -------------------------------------------------------------------------
 * Table API
 *
 * We ask for `Accept: application/json;as=Table;…` and let the apiserver work
 * out the columns — including the `additionalPrinterColumns` of every CRD. No
 * hand-written view is needed to support a new type.
 * ------------------------------------------------------------------------- */

export type TableColumn = {
	name: string;
	type: string;
	format?: string;
	description?: string;
	/** 0 = default column, 1 = `-o wide` column. */
	priority?: number;
};

export type TableRow = {
	cells: Array<string | number | boolean | null>;
	/** Present depending on `includeObject`; in practice a partial object. */
	object?: KubeObject;
	conditions?: Array<{ type: string; status: string; reason?: string; message?: string }>;
};

export type TableResult = {
	kind: 'Table';
	apiVersion?: string;
	metadata?: { resourceVersion?: string; continue?: string };
	columnDefinitions: TableColumn[];
	rows: TableRow[];
};

export function isTable(value: unknown): value is TableResult {
	return !!value && typeof value === 'object' && (value as TableResult).kind === 'Table';
}

/* -------------------------------------------------------------------------
 * Discovery
 * ------------------------------------------------------------------------- */

export type ApiResource = GVR & {
	kind: string;
	namespaced: boolean;
	verbs: string[];
	shortNames?: string[];
	categories?: string[];
	singular?: string;
};

export type ApiResourceIndex = {
	/** Key: `group/version/resource`, unique and stable. */
	byKey: Record<string, ApiResource>;
	/** Every listable resource, sorted by kind. */
	all: ApiResource[];
	fetchedAt: number;
};

/* -------------------------------------------------------------------------
 * Call options
 * ------------------------------------------------------------------------- */

export type ListOptions = {
	namespace?: string;
	labelSelector?: string;
	fieldSelector?: string;
	limit?: number;
	continue?: string;
	resourceVersion?: string;
	/**
	 * `table` asks for the kubectl rendering, `object` for raw objects, and
	 * `metadata` for PartialObjectMetadata — name, namespace, labels, owner
	 * references and nothing else.
	 *
	 * The third exists for Secrets. Drawing "this pod mounts that secret" needs
	 * the name and not one byte of the payload, and sending every secret in the
	 * cluster to a browser to draw a line would be both slow and indefensible.
	 */
	format?: 'table' | 'object' | 'metadata';
};

export type PodRef = { namespace: string; pod: string; container?: string };

export type LogOptions = {
	container?: string;
	follow?: boolean;
	tailLines?: number;
	sinceSeconds?: number;
	previous?: boolean;
	timestamps?: boolean;
};

export type WatchEvent =
	| { type: 'ADDED' | 'MODIFIED' | 'DELETED'; object: KubeObject }
	| { type: 'BOOKMARK'; resourceVersion: string }
	| { type: 'ERROR'; code: number; reason: string };

export type DeleteOptions = {
	propagationPolicy?: 'Foreground' | 'Background' | 'Orphan';
	gracePeriodSeconds?: number;
};

export type PatchType = 'merge' | 'json' | 'strategic' | 'apply';

/* -------------------------------------------------------------------------
 * Errors
 *
 * Typed, because the caller has to tell "sign in again" apart from "retry"
 * and from "you are not allowed, hide the button".
 * ------------------------------------------------------------------------- */

export class KubeError extends Error {
	constructor(
		readonly code: number,
		readonly reason: string,
		message: string,
		readonly details?: unknown
	) {
		super(message);
		this.name = 'KubeError';
	}
}

/** 401 — the session is gone: sign in again. */
export class SessionExpired extends KubeError {
	constructor(message = 'Session expired') {
		super(401, 'Unauthorized', message);
		this.name = 'SessionExpired';
	}
}

/** 403 — authenticated, but RBAC says no. Never retry. */
export class Forbidden extends KubeError {
	constructor(message = 'Access denied') {
		super(403, 'Forbidden', message);
		this.name = 'Forbidden';
	}
}

/** 410 — the watch resourceVersion is too old: the collection must be relisted. */
export class Expired extends KubeError {
	constructor(message = 'resourceVersion expired') {
		super(410, 'Expired', message);
		this.name = 'Expired';
	}
}

/** 409 on a Server-Side Apply: another fieldManager owns the fields. */
export class ApplyConflict extends KubeError {
	constructor(
		message: string,
		readonly fields: string[],
		readonly managers: string[]
	) {
		super(409, 'Conflict', message);
		this.name = 'ApplyConflict';
	}
}

/** Builds the typed error matching an apiserver `Status` object. */
export function kubeErrorFrom(code: number, body: unknown): KubeError {
	const status = (body ?? {}) as {
		reason?: string;
		message?: string;
		details?: { causes?: Array<{ field?: string; message?: string }> };
	};
	const reason = status.reason ?? String(code);
	const message = status.message ?? `Error ${code}`;

	if (code === 401) return new SessionExpired(message);
	if (code === 403) return new Forbidden(message);
	if (code === 410) return new Expired(message);
	if (code === 409 && reason === 'Conflict') {
		const causes = status.details?.causes ?? [];
		const fields = causes.map((c) => c.field ?? '').filter(Boolean);
		const managers = [
			...new Set(
				causes.flatMap((c) => [...(c.message ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]))
			)
		];
		return new ApplyConflict(message, fields, managers);
	}
	return new KubeError(code, reason, message, status.details);
}
