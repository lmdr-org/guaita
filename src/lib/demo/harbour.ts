import { appliedBy, World } from './build';
import type { Facts } from './controllers';
import { stamp, suffix, uid } from './random';

/**
 * Saltmarsh Ferries, on a bad morning.
 *
 * A company that does not exist, on names and addresses reserved for examples:
 * `.example` for hosts (RFC 2606), 192.0.2.0/24 for machines (RFC 5737). The
 * test in `invented.test.ts` holds every string of this file to that.
 *
 * Nine things are wrong, all of them ordinary. `faults.ts` lists them.
 */

const REGISTRY = 'registry.saltmarsh.example';

const image = (tags: string[], cpu: number, memory: number, boot = 6) => ({
	tags,
	cpu,
	memory,
	boot
});

export const harbourFacts: Facts = {
	images: {
		[`${REGISTRY}/booking/web`]: image(['5.1.4', '5.2.0'], 0.06, 118, 22),
		[`${REGISTRY}/booking/api`]: image(['3.9.1'], 0.11, 204),
		[`${REGISTRY}/booking/seatmap`]: image(['1.8.0', '1.8.1', '1.9.0'], 0.04, 88),
		[`${REGISTRY}/payments/gateway`]: image(['2.4.0'], 0.05, 142),
		[`${REGISTRY}/payments/ledger`]: image(['4.0.2'], 0.09, 310),
		[`${REGISTRY}/timetable/planner`]: image(['0.31.0'], 0.42, 1240),
		[`${REGISTRY}/timetable/import`]: image(['0.31.0'], 0.2, 240),
		[`${REGISTRY}/timetable/refresh`]: image(['0.31.0'], 0.05, 48, 9),
		[`${REGISTRY}/notices/mailer`]: image(['1.2.3'], 0.02, 74),
		[`${REGISTRY}/notices/board`]: image(['2.0.0'], 0.03, 96),
		[`${REGISTRY}/crew/rota`]: image(['7.3.0'], 0.03, 131),
		[`${REGISTRY}/crew/photos`]: image(['1.0.5'], 0.02, 66),
		'docker.io/library/postgres': image(['17.6'], 0.08, 412),
		'docker.io/library/redis': image(['8.2'], 0.02, 38),
		'docker.io/library/traefik': image(['v3.5'], 0.05, 97),
		'registry.k8s.io/coredns/coredns': image(['v1.12.1'], 0.02, 41),
		'registry.k8s.io/metrics-server/metrics-server': image(['v0.8.0'], 0.03, 58),
		'quay.io/jetstack/cert-manager-controller': image(['v1.19.1'], 0.02, 63),
		'ghcr.io/external-secrets/external-secrets': image(['v1.1.0'], 0.02, 71),
		'ghcr.io/fluxcd/kustomize-controller': image(['v1.7.2'], 0.04, 112),
		'ghcr.io/fluxcd/helm-controller': image(['v1.4.3'], 0.03, 104),
		'ghcr.io/fluxcd/source-controller': image(['v1.7.3'], 0.03, 86),
		'quay.io/prometheus/prometheus': image(['v3.7.3'], 0.21, 760),
		'quay.io/prometheus/node-exporter': image(['v1.10.2'], 0.01, 19),
		[`${REGISTRY}/platform/kestrel`]: image(['4.2.1'], 0.03, 83)
	},
	vault: {
		'booking/database': ['username', 'password'],
		'payments/gateway': ['api-key', 'webhook-key'],
		'notices/mailer': ['smtp-user', 'smtp-password'],
		'crew/database': ['username', 'password']
	},
	dns: ['book.saltmarsh.example', 'tides.saltmarsh.example', 'crew.saltmarsh.example'],
	charts: { kestrel: { integers: ['replicaCount'], deployment: 'kestrel' } },
	placement: {
		'timetable/planner': ['quay-2', 'quay-2', 'pier-1'],
		'booking/web': ['quay-1', 'pier-1'],
		'booking/api': ['quay-1', 'pier-1'],
		'booking/seatmap': ['quay-1', 'pier-1'],
		'booking/database': ['pier-1'],
		'monitoring/prometheus': ['quay-1'],
		'notices/board': ['quay-2'],
		'crew/database': ['quay-1']
	},
	pastRestarts: { 'payments/ledger': 14 }
};

export function harbour(now: number): World {
	const w = new World(now);
	const ours = (path: string) => `${REGISTRY}/${path}`;
	const secret = (name: string, key: string, env: string) => ({
		name: env,
		valueFrom: { secretKeyRef: { name, key } }
	});
	const everywhere = [{ key: 'node-role.kubernetes.io/control-plane', operator: 'Exists' }];

	for (const [name, age] of [
		['default', 412],
		['kube-system', 412],
		['flux-system', 409],
		['ingress', 409],
		['cert-manager', 409],
		['external-secrets', 398],
		['monitoring', 391],
		['booking', 380],
		['payments', 380],
		['timetable', 352],
		['notices', 214],
		['crew', 96]
	] as const)
		w.namespace(name, age);

	w.node('helm-1', 'control-plane', '192.0.2.10', { cpu: '4', memory: '8Gi', disk: '118Gi' }, 412)
		.node('quay-1', 'worker', '192.0.2.21', { cpu: '4', memory: '8Gi', disk: '236Gi' }, 412)
		.node('quay-2', 'worker', '192.0.2.22', { cpu: '4', memory: '4Gi', disk: '118Gi' }, 412)
		.node('pier-1', 'worker', '192.0.2.31', { cpu: '4', memory: '8Gi', disk: '236Gi' }, 187);

	// Nobody ever marked it as the default: every claim that relies on one waits.
	w.add(
		'storage.k8s.io/storageclasses',
		'storage.k8s.io/v1',
		'StorageClass',
		{ name: 'replicated' },
		409,
		{
			provisioner: 'csi.saltmarsh.example',
			reclaimPolicy: 'Delete',
			volumeBindingMode: 'Immediate',
			allowVolumeExpansion: true
		}
	);

	/* What keeps the cluster going. */
	w.deployment({
		namespace: 'kube-system',
		name: 'coredns',
		image: 'registry.k8s.io/coredns/coredns:v1.12.1',
		age: 412,
		replicas: 2,
		cpu: '100m',
		memory: '70Mi',
		port: 53,
		tolerations: everywhere
	})
		.deployment({
			namespace: 'kube-system',
			name: 'metrics-server',
			image: 'registry.k8s.io/metrics-server/metrics-server:v0.8.0',
			age: 180,
			cpu: '100m',
			memory: '70Mi',
			port: 10250
		})
		.workload('DaemonSet', {
			namespace: 'monitoring',
			name: 'node-exporter',
			image: 'quay.io/prometheus/node-exporter:v1.10.2',
			age: 391,
			cpu: '20m',
			memory: '24Mi',
			limit: '64Mi',
			tolerations: everywhere
		})
		.workload('StatefulSet', {
			namespace: 'monitoring',
			name: 'prometheus',
			image: 'quay.io/prometheus/prometheus:v3.7.3',
			age: 391,
			cpu: '300m',
			memory: '700Mi',
			limit: '2Gi',
			port: 9090,
			claim: 'prometheus-data'
		})
		.claim('monitoring', 'prometheus-data', '40Gi', 391, 'replicated')
		.workload('DaemonSet', {
			namespace: 'ingress',
			name: 'traefik',
			image: 'docker.io/library/traefik:v3.5',
			age: 409,
			cpu: '100m',
			memory: '96Mi',
			port: 8000,
			tolerations: everywhere
		})
		.deployment({
			namespace: 'cert-manager',
			name: 'cert-manager',
			image: 'quay.io/jetstack/cert-manager-controller:v1.19.1',
			age: 409,
			port: 9402,
			from: 'platform'
		})
		.deployment({
			namespace: 'external-secrets',
			name: 'external-secrets',
			image: 'ghcr.io/external-secrets/external-secrets:v1.1.0',
			age: 398,
			port: 8080,
			from: 'platform'
		});
	for (const name of ['kustomize-controller', 'helm-controller', 'source-controller'] as const) {
		const tag = {
			'kustomize-controller': 'v1.7.2',
			'helm-controller': 'v1.4.3',
			'source-controller': 'v1.7.3'
		}[name];
		w.deployment({
			namespace: 'flux-system',
			name,
			image: `ghcr.io/fluxcd/${name}:${tag}`,
			age: 409,
			cpu: '100m',
			port: 8080,
			from: 'flux-system'
		});
	}

	/* What the company runs. */
	w.externalSecret('booking', 'database', 380, {
		username: ['booking/database', 'username'],
		password: ['booking/database', 'password']
	})
		.claim('booking', 'database', '20Gi', 380, 'replicated')
		.workload('StatefulSet', {
			namespace: 'booking',
			name: 'database',
			image: 'docker.io/library/postgres:17.6',
			age: 380,
			cpu: '250m',
			memory: '400Mi',
			limit: '1Gi',
			port: 5432,
			claim: 'database',
			from: 'booking'
		})
		.deployment({
			namespace: 'booking',
			name: 'web',
			image: ours('booking/web:5.1.4'),
			age: 380,
			replicas: 3,
			cpu: '100m',
			memory: '128Mi',
			port: 8080,
			from: 'booking'
		})
		.deployment({
			namespace: 'booking',
			name: 'api',
			image: ours('booking/api:3.9.1'),
			age: 380,
			replicas: 2,
			cpu: '150m',
			memory: '192Mi',
			limit: '384Mi',
			port: 8080,
			from: 'booking',
			env: [secret('database', 'password', 'DATABASE_PASSWORD')]
		})
		.deployment({
			namespace: 'booking',
			name: 'seatmap',
			image: ours('booking/seatmap:1.8.1'),
			age: 120,
			replicas: 2,
			port: 8080,
			from: 'booking'
		})
		.deployment({
			namespace: 'booking',
			name: 'sessions',
			image: 'docker.io/library/redis:8.2',
			age: 380,
			port: 6379,
			from: 'booking'
		})
		.site('booking', 'web', 'book.saltmarsh.example', 380, '192.0.2.80')
		.certificate('booking', 'web-tls', 'book.saltmarsh.example', 380);

	w.externalSecret('payments', 'gateway', 380, { 'api-key': ['payments/gateway', 'api-key'] })
		.deployment({
			namespace: 'payments',
			name: 'gateway',
			image: ours('payments/gateway:2.4.0'),
			age: 380,
			replicas: 2,
			cpu: '100m',
			memory: '128Mi',
			port: 8080,
			from: 'payments',
			env: [secret('gateway', 'api-key', 'API_KEY')]
		})
		.deployment({
			namespace: 'payments',
			name: 'ledger',
			image: ours('payments/ledger:4.0.2'),
			age: 0.052,
			cpu: '150m',
			memory: '256Mi',
			limit: '256Mi',
			port: 8080,
			from: 'payments'
		});

	w.configMap(
		'timetable',
		'planner',
		{ 'planner.yaml': 'horizon: 14d\nrecompute: 15m\nports: [north, south, island]\n' },
		352
	)
		.deployment({
			namespace: 'timetable',
			name: 'planner',
			image: ours('timetable/planner:0.31.0'),
			age: 41,
			replicas: 3,
			cpu: '400m',
			memory: '512Mi',
			limit: '2Gi',
			port: 8080,
			from: 'timetable',
			env: [
				{
					name: 'PLANNER_CONFIG',
					valueFrom: { configMapKeyRef: { name: 'planner', key: 'planner.yaml' } }
				}
			]
		})
		.deployment({
			namespace: 'timetable',
			name: 'import',
			image: ours('timetable/import:0.31.0'),
			age: 0.11,
			cpu: '6',
			memory: '256Mi',
			limit: '512Mi',
			from: 'timetable'
		})
		.cron('timetable', 'refresh', '*/2 * * * *', ours('timetable/refresh:0.31.0'), 352, 1)
		.site('timetable', 'planner', 'tides.saltmarsh.example', 352, '192.0.2.80')
		.certificate('timetable', 'planner-tls', 'tidse.saltmarsh.example', 0.9);

	w.externalSecret('notices', 'mailer', 0.17, {
		'smtp-user': ['notices/mailer', 'smtp-user'],
		'smtp-password': ['notices/mailer', 'smtp-pasword']
	})
		.deployment({
			namespace: 'notices',
			name: 'mailer',
			image: ours('notices/mailer:1.2.3'),
			age: 0.17,
			port: 8080,
			from: 'notices',
			env: [
				secret('mailer', 'smtp-user', 'SMTP_USER'),
				secret('mailer', 'smtp-password', 'SMTP_PASSWORD')
			]
		})
		.deployment({
			namespace: 'notices',
			name: 'board',
			image: ours('notices/board:2.0.0'),
			age: 214,
			port: 8080,
			from: 'notices'
		});

	w.externalSecret('crew', 'database', 96, {
		username: ['crew/database', 'username'],
		password: ['crew/database', 'password']
	})
		.claim('crew', 'database', '8Gi', 96, 'replicated')
		.workload('StatefulSet', {
			namespace: 'crew',
			name: 'database',
			image: 'docker.io/library/postgres:17.6',
			age: 96,
			cpu: '100m',
			memory: '400Mi',
			limit: '1Gi',
			port: 5432,
			claim: 'database',
			from: 'crew'
		})
		.deployment({
			namespace: 'crew',
			name: 'rota',
			image: ours('crew/rota:7.3.0'),
			age: 96,
			replicas: 2,
			port: 8080,
			from: 'crew',
			env: [secret('database', 'password', 'DATABASE_PASSWORD')]
		})
		.site('crew', 'rota', 'crew.saltmarsh.example', 96, '192.0.2.80')
		.certificate('crew', 'rota-tls', 'crew.saltmarsh.example', 96)
		.claim('crew', 'photos', '30Gi', 0.07)
		.deployment({
			namespace: 'crew',
			name: 'photos',
			image: ours('crew/photos:1.0.5'),
			age: 0.07,
			port: 8080,
			claim: 'photos',
			from: 'crew'
		});

	w.deployment({
		namespace: 'monitoring',
		name: 'kestrel',
		image: ours('platform/kestrel:4.2.1'),
		age: 63,
		port: 8080,
		release: 'kestrel'
	});

	/* Flux. */
	const source = (resource: string, type: string, name: string, url: string) =>
		w.add(
			`source.toolkit.fluxcd.io/${resource}`,
			'source.toolkit.fluxcd.io/v1',
			type,
			{ namespace: 'flux-system', name, labels: appliedBy('flux-system') },
			409,
			{
				spec: {
					interval: '5m',
					url,
					...(type === 'GitRepository' ? { ref: { branch: 'main' } } : {})
				}
			}
		);
	source(
		'gitrepositories',
		'GitRepository',
		'fleet',
		'https://git.saltmarsh.example/platform/fleet'
	);
	source(
		'helmrepositories',
		'HelmRepository',
		'kestrel',
		'https://charts.saltmarsh.example/kestrel'
	);
	w.kustomization('flux-system', 409)
		.kustomization('platform', 409, { wait: true })
		.kustomization('payments', 380, { wait: true, dependsOn: [{ name: 'platform' }] })
		.kustomization('booking', 380, { dependsOn: [{ name: 'payments' }] })
		.kustomization('timetable', 352, { dependsOn: [{ name: 'platform' }] })
		.kustomization('notices', 214, { dependsOn: [{ name: 'platform' }] })
		.kustomization('crew', 96, { dependsOn: [{ name: 'platform' }] });
	w.add(
		'helm.toolkit.fluxcd.io/helmreleases',
		'helm.toolkit.fluxcd.io/v2',
		'HelmRelease',
		{ namespace: 'monitoring', name: 'kestrel', labels: appliedBy('platform') },
		63,
		{
			spec: {
				interval: '30m',
				chart: {
					spec: {
						chart: 'kestrel',
						version: '4.2.1',
						sourceRef: { kind: 'HelmRepository', name: 'kestrel', namespace: 'flux-system' }
					}
				},
				values: { replicaCount: 'two', retention: '30d', alerts: { channel: 'on-call' } }
			}
		}
	);

	digest(w, ours('notices/mailer:1.2.3'));
	return w;
}

/** Last night's newsletter, which gave up after three tries. */
function digest(w: World, image: string): void {
	const minute = Math.floor((w.now - 5.4 * 3_600_000) / 60_000);
	const name = `digest-${minute}`;
	const at = stamp(minute * 60_000);
	const job = uid(name);
	w.cron('notices', 'digest', '0 5 * * *', image, 214, 5.4 * 60);
	w.seeds.push({
		kind: 'batch/jobs',
		object: {
			apiVersion: 'batch/v1',
			kind: 'Job',
			metadata: { namespace: 'notices', name, uid: job, creationTimestamp: at },
			spec: { completions: 1, backoffLimit: 0, template: w.job('digest', image) },
			status: {
				startTime: at,
				failed: 1,
				conditions: [
					{
						type: 'Failed',
						status: 'True',
						reason: 'BackoffLimitExceeded',
						message: 'Job has reached the specified backoff limit'
					}
				]
			}
		}
	});
	const died = {
		exitCode: 1,
		reason: 'Error',
		startedAt: at,
		finishedAt: stamp(Date.parse(at) + 31_000)
	};
	w.seeds.push({
		kind: '/pods',
		object: {
			apiVersion: 'v1',
			kind: 'Pod',
			metadata: {
				namespace: 'notices',
				name: `${name}-${suffix(name, 5)}`,
				creationTimestamp: at,
				labels: { 'app.kubernetes.io/name': 'digest', 'batch.kubernetes.io/job-name': name },
				ownerReferences: [{ kind: 'Job', name, uid: job, controller: true }]
			},
			spec: { ...w.job('digest', image).spec, nodeName: 'pier-1' },
			status: {
				phase: 'Failed',
				startTime: at,
				podIP: '10.244.3.77',
				conditions: [{ type: 'Ready', status: 'False', reason: 'PodFailed' }],
				containerStatuses: [
					{ name: 'digest', image, ready: false, restartCount: 0, state: { terminated: died } }
				]
			}
		}
	});
}

/**
 * The part of the past that is a change rather than a state: two releases went
 * out this morning. One is still rolling, the other never will.
 */
export const harbourReleases = [
	{
		namespace: 'booking',
		name: 'seatmap',
		image: `${REGISTRY}/booking/seatmap:1.9.O`,
		secondsAgo: 1560
	},
	{ namespace: 'booking', name: 'web', image: `${REGISTRY}/booking/web:5.2.0`, secondsAgo: 14 }
];
