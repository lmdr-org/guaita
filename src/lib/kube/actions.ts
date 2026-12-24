import type { KubeTransport } from './transport';
import { apiVersionOf } from './path';
import type { ApiResource, GVR, KubeObject } from './types';

/**
 * The seven or so interventions people actually perform from a phone.
 *
 * Raw YAML is the escape hatch, not the main path — so each of these is a
 * single, named, reversible-ish operation with its own confirmation rules
 * rather than a generic editor.
 */

export type Confirm =
	/** Runs straight away. */
	| 'none'
	/** One tap to confirm. */
	| 'simple'
	/** The object's name has to be typed: nothing rebuilds it if this is wrong. */
	| 'type-name';

export type Action = {
	id: string;
	label: string;
	/** Shown under the label; says what will actually happen. */
	description?: string;
	destructive?: boolean;
	confirm: Confirm;
	/** RBAC verb this needs, so the UI can hide what the user cannot do. */
	verb: 'get' | 'patch' | 'update' | 'delete';
	/** Present when the action needs a replica count. */
	replicas?: number;
	run(ctx: ActionContext): Promise<string>;
};

export type ActionContext = {
	transport: KubeTransport;
	gvr: GVR;
	object: KubeObject;
	/** Only set for actions that declared `replicas`. */
	value?: number;
};

const SCALABLE = new Set(['Deployment', 'StatefulSet', 'ReplicaSet']);
const RESTARTABLE = new Set(['Deployment', 'StatefulSet', 'DaemonSet']);
const FLUX_GROUPS = [
	'kustomize.toolkit.fluxcd.io',
	'helm.toolkit.fluxcd.io',
	'source.toolkit.fluxcd.io'
];

/**
 * Kinds nothing recreates. Deleting one of these is not a rollout, it is data
 * loss, so the name has to be typed out.
 */
const IRREPLACEABLE = new Set([
	'Namespace',
	'PersistentVolumeClaim',
	'PersistentVolume',
	'StatefulSet',
	'CustomResourceDefinition',
	'Secret',
	// A Node object is recreated by the kubelet, but deleting it evicts every
	// pod on it first. That is a drain by accident, from a phone.
	'Node'
]);

/** True when Flux owns the object: deleting it means Flux will put it back. */
export function fluxManaged(object: KubeObject): string | undefined {
	const labels = object.metadata.labels ?? {};
	const name = labels['kustomize.toolkit.fluxcd.io/name'];
	const namespace = labels['kustomize.toolkit.fluxcd.io/namespace'];
	return name ? `${namespace ? `${namespace}/` : ''}${name}` : undefined;
}

const now = () => new Date().toISOString();

export function actionsFor(object: KubeObject, gvr: GVR, resource?: ApiResource): Action[] {
	const kind = object.kind ?? resource?.kind ?? '';
	const verbs = resource?.verbs ?? [];
	const can = (verb: string) => verbs.length === 0 || verbs.includes(verb);
	const out: Action[] = [];

	if (SCALABLE.has(kind) && can('patch')) {
		out.push({
			id: 'scale',
			label: 'Scale',
			description: 'Change the desired replica count.',
			confirm: 'none',
			verb: 'patch',
			replicas: object.spec?.replicas ?? 0,
			run: async ({ transport, gvr, object, value }) => {
				// The `scale` subresource rather than the object: it is the one
				// place where writing replicas cannot clobber anything else.
				await transport.patch(
					gvr,
					object.metadata.name,
					object.metadata.namespace,
					{ spec: { replicas: value ?? 0 } },
					'merge',
					'scale'
				);
				return `Scaled to ${value} replica${value === 1 ? '' : 's'}`;
			}
		});
	}

	if (RESTARTABLE.has(kind) && can('patch')) {
		out.push({
			id: 'restart',
			label: 'Restart rollout',
			description: 'Recreates every pod, one batch at a time.',
			confirm: 'simple',
			verb: 'patch',
			run: async ({ transport, gvr, object }) => {
				// Exactly what `kubectl rollout restart` does: touch an annotation on
				// the pod template so the controller sees a new revision.
				await transport.patch(
					gvr,
					object.metadata.name,
					object.metadata.namespace,
					{
						spec: {
							template: {
								metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': now() } }
							}
						}
					},
					'strategic'
				);
				return 'Rollout restarted';
			}
		});
	}

	if (kind === 'Node' && can('patch')) {
		const cordoned = object.spec?.unschedulable === true;
		out.push({
			id: 'cordon',
			label: cordoned ? 'Uncordon' : 'Cordon',
			description: cordoned
				? 'Allow the scheduler to place pods here again.'
				: 'Stop scheduling new pods here. Running pods stay put.',
			confirm: 'simple',
			verb: 'patch',
			run: async ({ transport, gvr, object }) => {
				await transport.patch(
					gvr,
					object.metadata.name,
					undefined,
					{ spec: { unschedulable: !cordoned } },
					'merge'
				);
				return cordoned ? 'Node uncordoned' : 'Node cordoned';
			}
		});
	}

	if (FLUX_GROUPS.includes(gvr.group) && can('patch')) {
		out.push({
			id: 'reconcile',
			label: 'Reconcile now',
			description: 'Asks Flux to sync this immediately instead of at the next interval.',
			confirm: 'none',
			verb: 'patch',
			run: async ({ transport, gvr, object }) => {
				await transport.patch(
					gvr,
					object.metadata.name,
					object.metadata.namespace,
					{ metadata: { annotations: { 'reconcile.fluxcd.io/requestedAt': now() } } },
					'merge'
				);
				return 'Reconciliation requested';
			}
		});

		const suspended = object.spec?.suspend === true;
		out.push({
			id: 'suspend',
			label: suspended ? 'Resume' : 'Suspend',
			description: suspended
				? 'Flux starts reconciling this again.'
				: 'Flux stops reconciling this until it is resumed.',
			confirm: 'simple',
			verb: 'patch',
			run: async ({ transport, gvr, object }) => {
				await transport.patch(
					gvr,
					object.metadata.name,
					object.metadata.namespace,
					{ spec: { suspend: !suspended } },
					'merge'
				);
				return suspended ? 'Resumed' : 'Suspended';
			}
		});
	}

	if (can('delete')) {
		const managed = fluxManaged(object);
		out.push({
			id: 'delete',
			label: 'Delete',
			description: managed
				? `Managed by Flux (${managed}) — it will be recreated on the next reconciliation.`
				: IRREPLACEABLE.has(kind)
					? 'Nothing recreates this.'
					: undefined,
			destructive: true,
			confirm: IRREPLACEABLE.has(kind) ? 'type-name' : 'simple',
			verb: 'delete',
			run: async ({ transport, gvr, object }) => {
				await transport.delete(gvr, object.metadata.name, object.metadata.namespace);
				return `${object.metadata.name} deleted`;
			}
		});
	}

	return out;
}

/** Human-readable target, for confirmation dialogs. */
export function describeTarget(object: KubeObject, gvr: GVR): string {
	const kind = object.kind ?? gvr.resource;
	const where = object.metadata.namespace ? ` in ${object.metadata.namespace}` : '';
	return `${kind} ${object.metadata.name}${where} (${apiVersionOf(gvr)})`;
}
