import { age, bytes, millicores, quantity } from '$lib/kube/format';
import type { KubeObject, TableColumn } from '$lib/kube/types';

/**
 * The types the demo cluster serves, and how each one prints.
 *
 * The columns are the apiserver's own, down to their order and priority: the
 * list view has no per-kind code, so a demo that rendered its own tables would
 * be demonstrating something else.
 */

type Cell = string | number | boolean | null;

export type DemoKind = {
	group: string;
	version: string;
	resource: string;
	kind: string;
	namespaced: boolean;
	shortNames?: string[];
	/** Read-only kinds: what a metrics API or an event stream lets you do. */
	readOnly?: boolean;
	columns: TableColumn[];
	cells: (object: KubeObject, now: number) => Cell[];
};

const col = (name: string, priority = 0, type = 'string'): TableColumn => ({
	name,
	type,
	priority
});

const NAME = col('Name');
const AGE = col('Age');

const ageOf = (o: KubeObject, now: number) => age(o.metadata.creationTimestamp, now) || '<unknown>';
const none = (value: unknown) =>
	value === undefined || value === null || value === '' ? '<none>' : String(value);

type Condition = { type: string; status: string; reason?: string; message?: string };
const condition = (o: KubeObject, type = 'Ready'): Condition | undefined =>
	(o.status?.conditions as Condition[] | undefined)?.find((c) => c.type === type);

type Status = {
	name: string;
	ready?: boolean;
	restartCount?: number;
	state?: Record<string, { reason?: string; exitCode?: number }>;
	lastState?: { terminated?: { finishedAt?: string } };
};

/** kubectl's STATUS column, which is not the phase: the most telling reason wins. */
function podStatus(pod: KubeObject): string {
	if (pod.metadata.deletionTimestamp) return 'Terminating';
	for (const c of (pod.status?.containerStatuses ?? []) as Status[]) {
		const reason = c.state?.waiting?.reason ?? c.state?.terminated?.reason;
		if (reason) return reason;
	}
	return pod.status?.reason ?? pod.status?.phase ?? 'Unknown';
}

function podCells(pod: KubeObject, now: number): Cell[] {
	const statuses = (pod.status?.containerStatuses ?? []) as Status[];
	const total = pod.spec?.containers?.length ?? 0;
	const restarts = statuses.reduce((n, c) => n + (c.restartCount ?? 0), 0);
	const last = statuses
		.map((c) => Date.parse(c.lastState?.terminated?.finishedAt ?? ''))
		.filter((t) => !Number.isNaN(t));
	return [
		pod.metadata.name,
		`${statuses.filter((c) => c.ready).length}/${total}`,
		podStatus(pod),
		restarts && last.length ? `${restarts} (${age(Math.max(...last), now)} ago)` : restarts,
		ageOf(pod, now),
		none(pod.status?.podIP),
		none(pod.spec?.nodeName),
		'<none>',
		'<none>'
	];
}

const containers = (o: KubeObject): Array<{ name: string; image: string }> =>
	o.spec?.template?.spec?.containers ?? [];
const names = (o: KubeObject) =>
	containers(o)
		.map((c) => c.name)
		.join(',');
const images = (o: KubeObject) =>
	containers(o)
		.map((c) => c.image)
		.join(',');
const selector = (o: KubeObject) =>
	Object.entries((o.spec?.selector?.matchLabels ?? o.spec?.selector ?? {}) as object)
		.map(([k, v]) => `${k}=${v}`)
		.join(',') || '<none>';

/** What every condition-bearing custom resource prints. */
const ready = (o: KubeObject) => condition(o)?.status ?? 'Unknown';
const message = (o: KubeObject) => condition(o)?.message ?? '';

const FLUX_COLUMNS = [NAME, AGE, col('Ready'), col('Status')];
const fluxCells = (o: KubeObject, now: number): Cell[] => [
	o.metadata.name,
	ageOf(o, now),
	ready(o),
	message(o)
];
const SOURCE_COLUMNS = [NAME, col('URL'), AGE, col('Ready'), col('Status')];
const sourceCells = (o: KubeObject, now: number): Cell[] => [
	o.metadata.name,
	o.spec?.url ?? '',
	ageOf(o, now),
	ready(o),
	message(o)
];

const PLAIN = [NAME, AGE];
const plainCells = (o: KubeObject, now: number): Cell[] => [o.metadata.name, ageOf(o, now)];

const core = (
	resource: string,
	kind: string,
	namespaced: boolean,
	shortNames: string[] | undefined,
	columns: TableColumn[],
	cells: DemoKind['cells'],
	readOnly = false
): DemoKind => ({
	group: '',
	version: 'v1',
	resource,
	kind,
	namespaced,
	shortNames,
	columns,
	cells,
	readOnly
});

const keys = (o: KubeObject) => Object.keys(o.data ?? {}).length;

export const KINDS: DemoKind[] = [
	core(
		'pods',
		'Pod',
		true,
		['po'],
		[
			NAME,
			col('Ready'),
			col('Status'),
			col('Restarts'),
			AGE,
			col('IP', 1),
			col('Node', 1),
			col('Nominated Node', 1),
			col('Readiness Gates', 1)
		],
		podCells
	),
	core(
		'nodes',
		'Node',
		false,
		['no'],
		[
			NAME,
			col('Status'),
			col('Roles'),
			AGE,
			col('Version'),
			col('Internal-IP', 1),
			col('OS-Image', 1)
		],
		(o, now) => [
			o.metadata.name,
			`${condition(o)?.status === 'True' ? 'Ready' : 'NotReady'}${o.spec?.unschedulable ? ',SchedulingDisabled' : ''}`,
			Object.keys(o.metadata.labels ?? {})
				.filter((l) => l.startsWith('node-role.kubernetes.io/'))
				.map((l) => l.split('/')[1])
				.join(',') || '<none>',
			ageOf(o, now),
			o.status?.nodeInfo?.kubeletVersion,
			o.status?.addresses?.[0]?.address,
			o.status?.nodeInfo?.osImage
		]
	),
	core('namespaces', 'Namespace', false, ['ns'], [NAME, col('Status'), AGE], (o, now) => [
		o.metadata.name,
		o.status?.phase,
		ageOf(o, now)
	]),
	core(
		'services',
		'Service',
		true,
		['svc'],
		[
			NAME,
			col('Type'),
			col('Cluster-IP'),
			col('External-IP'),
			col('Port(s)'),
			AGE,
			col('Selector', 1)
		],
		(o, now) => [
			o.metadata.name,
			o.spec?.type,
			o.spec?.clusterIP,
			none(o.status?.loadBalancer?.ingress?.[0]?.ip),
			((o.spec?.ports ?? []) as Array<{ port: number; protocol?: string }>)
				.map((p) => `${p.port}/${p.protocol ?? 'TCP'}`)
				.join(','),
			ageOf(o, now),
			selector(o)
		]
	),
	core('configmaps', 'ConfigMap', true, ['cm'], [NAME, col('Data'), AGE], (o, now) => [
		o.metadata.name,
		keys(o),
		ageOf(o, now)
	]),
	core('secrets', 'Secret', true, undefined, [NAME, col('Type'), col('Data'), AGE], (o, now) => [
		o.metadata.name,
		o.type ?? 'Opaque',
		keys(o),
		ageOf(o, now)
	]),
	core(
		'persistentvolumeclaims',
		'PersistentVolumeClaim',
		true,
		['pvc'],
		[
			NAME,
			col('Status'),
			col('Volume'),
			col('Capacity'),
			col('Access Modes'),
			col('StorageClass'),
			AGE
		],
		(o, now) => [
			o.metadata.name,
			o.status?.phase,
			o.spec?.volumeName ?? '',
			o.status?.capacity?.storage ?? '',
			o.spec?.accessModes?.[0] === 'ReadWriteOnce' ? 'RWO' : 'RWX',
			o.spec?.storageClassName,
			ageOf(o, now)
		]
	),
	core(
		'persistentvolumes',
		'PersistentVolume',
		false,
		['pv'],
		[
			NAME,
			col('Capacity'),
			col('Access Modes'),
			col('Reclaim Policy'),
			col('Status'),
			col('Claim'),
			col('StorageClass'),
			AGE
		],
		(o, now) => [
			o.metadata.name,
			o.spec?.capacity?.storage,
			'RWO',
			o.spec?.persistentVolumeReclaimPolicy,
			o.status?.phase,
			`${o.spec?.claimRef?.namespace}/${o.spec?.claimRef?.name}`,
			o.spec?.storageClassName,
			ageOf(o, now)
		]
	),
	core(
		'events',
		'Event',
		true,
		['ev'],
		[
			col('Last Seen'),
			col('Type'),
			col('Reason'),
			col('Object'),
			col('Message'),
			col('Count', 1),
			col('Name', 1)
		],
		(o, now) => [
			age(o.lastTimestamp, now),
			o.type,
			o.reason,
			`${String(o.involvedObject?.kind).toLowerCase()}/${o.involvedObject?.name}`,
			o.message,
			o.count ?? 1,
			o.metadata.name
		],
		true
	),
	core('serviceaccounts', 'ServiceAccount', true, ['sa'], PLAIN, plainCells),
	{
		group: 'apps',
		version: 'v1',
		resource: 'deployments',
		kind: 'Deployment',
		namespaced: true,
		shortNames: ['deploy'],
		columns: [
			NAME,
			col('Ready'),
			col('Up-to-date'),
			col('Available'),
			AGE,
			col('Containers', 1),
			col('Images', 1),
			col('Selector', 1)
		],
		cells: (o, now) => [
			o.metadata.name,
			`${o.status?.readyReplicas ?? 0}/${o.spec?.replicas ?? 0}`,
			o.status?.updatedReplicas ?? 0,
			o.status?.availableReplicas ?? 0,
			ageOf(o, now),
			names(o),
			images(o),
			selector(o)
		]
	},
	{
		group: 'apps',
		version: 'v1',
		resource: 'replicasets',
		kind: 'ReplicaSet',
		namespaced: true,
		shortNames: ['rs'],
		columns: [NAME, col('Desired'), col('Current'), col('Ready'), AGE, col('Images', 1)],
		cells: (o, now) => [
			o.metadata.name,
			o.spec?.replicas ?? 0,
			o.status?.replicas ?? 0,
			o.status?.readyReplicas ?? 0,
			ageOf(o, now),
			images(o)
		]
	},
	{
		group: 'apps',
		version: 'v1',
		resource: 'statefulsets',
		kind: 'StatefulSet',
		namespaced: true,
		shortNames: ['sts'],
		columns: [NAME, col('Ready'), AGE, col('Containers', 1), col('Images', 1)],
		cells: (o, now) => [
			o.metadata.name,
			`${o.status?.readyReplicas ?? 0}/${o.spec?.replicas ?? 0}`,
			ageOf(o, now),
			names(o),
			images(o)
		]
	},
	{
		group: 'apps',
		version: 'v1',
		resource: 'daemonsets',
		kind: 'DaemonSet',
		namespaced: true,
		shortNames: ['ds'],
		columns: [
			NAME,
			col('Desired'),
			col('Current'),
			col('Ready'),
			col('Up-to-date'),
			col('Available'),
			AGE
		],
		cells: (o, now) => [
			o.metadata.name,
			o.status?.desiredNumberScheduled ?? 0,
			o.status?.currentNumberScheduled ?? 0,
			o.status?.numberReady ?? 0,
			o.status?.updatedNumberScheduled ?? 0,
			o.status?.numberAvailable ?? 0,
			ageOf(o, now)
		]
	},
	{
		group: 'batch',
		version: 'v1',
		resource: 'jobs',
		kind: 'Job',
		namespaced: true,
		columns: [NAME, col('Status'), col('Completions'), col('Duration'), AGE],
		cells: (o, now) => [
			o.metadata.name,
			o.status?.succeeded ? 'Complete' : o.status?.failed ? 'Failed' : 'Running',
			`${o.status?.succeeded ?? 0}/${o.spec?.completions ?? 1}`,
			o.status?.startTime
				? age(
						o.status.startTime,
						o.status.completionTime ? Date.parse(o.status.completionTime) : now
					)
				: '',
			ageOf(o, now)
		]
	},
	{
		group: 'batch',
		version: 'v1',
		resource: 'cronjobs',
		kind: 'CronJob',
		namespaced: true,
		shortNames: ['cj'],
		columns: [NAME, col('Schedule'), col('Suspend'), col('Active'), col('Last Schedule'), AGE],
		cells: (o, now) => [
			o.metadata.name,
			o.spec?.schedule,
			o.spec?.suspend ? 'True' : 'False',
			o.status?.active?.length ?? 0,
			age(o.status?.lastScheduleTime, now),
			ageOf(o, now)
		]
	},
	{
		group: 'networking.k8s.io',
		version: 'v1',
		resource: 'ingresses',
		kind: 'Ingress',
		namespaced: true,
		shortNames: ['ing'],
		columns: [NAME, col('Class'), col('Hosts'), col('Address'), col('Ports'), AGE],
		cells: (o, now) => [
			o.metadata.name,
			o.spec?.ingressClassName,
			((o.spec?.rules ?? []) as Array<{ host: string }>).map((r) => r.host).join(','),
			o.status?.loadBalancer?.ingress?.[0]?.ip ?? '',
			o.spec?.tls ? '80, 443' : '80',
			ageOf(o, now)
		]
	},
	{
		group: 'storage.k8s.io',
		version: 'v1',
		resource: 'storageclasses',
		kind: 'StorageClass',
		namespaced: false,
		shortNames: ['sc'],
		columns: [NAME, col('Provisioner'), col('ReclaimPolicy'), col('VolumeBindingMode'), AGE],
		cells: (o, now) => [
			o.metadata.name,
			o.provisioner,
			o.reclaimPolicy,
			o.volumeBindingMode,
			ageOf(o, now)
		]
	},
	{
		group: 'kustomize.toolkit.fluxcd.io',
		version: 'v1',
		resource: 'kustomizations',
		kind: 'Kustomization',
		namespaced: true,
		shortNames: ['ks'],
		columns: FLUX_COLUMNS,
		cells: fluxCells
	},
	{
		group: 'helm.toolkit.fluxcd.io',
		version: 'v2',
		resource: 'helmreleases',
		kind: 'HelmRelease',
		namespaced: true,
		shortNames: ['hr'],
		columns: FLUX_COLUMNS,
		cells: fluxCells
	},
	{
		group: 'source.toolkit.fluxcd.io',
		version: 'v1',
		resource: 'gitrepositories',
		kind: 'GitRepository',
		namespaced: true,
		shortNames: ['gitrepo'],
		columns: SOURCE_COLUMNS,
		cells: sourceCells
	},
	{
		group: 'source.toolkit.fluxcd.io',
		version: 'v1',
		resource: 'helmrepositories',
		kind: 'HelmRepository',
		namespaced: true,
		shortNames: ['helmrepo'],
		columns: SOURCE_COLUMNS,
		cells: sourceCells
	},
	{
		group: 'cert-manager.io',
		version: 'v1',
		resource: 'certificates',
		kind: 'Certificate',
		namespaced: true,
		shortNames: ['cert', 'certs'],
		columns: [NAME, col('Ready'), col('Secret'), col('Issuer', 1), col('Status', 1), AGE],
		cells: (o, now) => [
			o.metadata.name,
			ready(o),
			o.spec?.secretName,
			o.spec?.issuerRef?.name,
			message(o),
			ageOf(o, now)
		]
	},
	{
		group: 'external-secrets.io',
		version: 'v1',
		resource: 'externalsecrets',
		kind: 'ExternalSecret',
		namespaced: true,
		shortNames: ['es'],
		columns: [NAME, col('Store'), col('Refresh Interval'), col('Status'), col('Ready')],
		cells: (o) => [
			o.metadata.name,
			o.spec?.secretStoreRef?.name,
			o.spec?.refreshInterval,
			condition(o)?.reason ?? '',
			ready(o)
		]
	},
	...(['nodes', 'pods'] as const).map((resource): DemoKind => ({
		group: 'metrics.k8s.io',
		version: 'v1beta1',
		resource,
		kind: resource === 'nodes' ? 'NodeMetrics' : 'PodMetrics',
		namespaced: resource === 'pods',
		readOnly: true,
		columns: [NAME, col('CPU'), col('Memory'), col('Window')],
		cells: (o) => {
			const list = (o.containers ?? [{ usage: o.usage }]) as Array<{
				usage: { cpu: string; memory: string };
			}>;
			return [
				o.metadata.name,
				millicores(list.reduce((n, c) => n + quantity(c.usage.cpu), 0)),
				bytes(list.reduce((n, c) => n + quantity(c.usage.memory), 0)),
				o.window
			];
		}
	}))
];

export const kindKey = (k: { group: string; resource: string }) => `${k.group}/${k.resource}`;
