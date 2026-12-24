import type { KubeObject } from '$lib/kube/types';
import { stamp } from './random';

/** Shorthand for the manifests the worlds are written in. */

export type Seed = { kind: string; object: KubeObject };

const DAY = 86_400_000;
const ago = (now: number, days: number) => stamp(now - days * DAY);

export type App = {
	namespace: string;
	name: string;
	image: string;
	/** Age in days. */
	age: number;
	replicas?: number;
	cpu?: string;
	memory?: string;
	limit?: string;
	port?: number;
	/** Flux Kustomization that applied it. */
	from?: string;
	/** HelmRelease that installed it, in the same namespace. */
	release?: string;
	env?: Array<Record<string, unknown>>;
	claim?: string;
	tolerations?: Array<Record<string, unknown>>;
};

/** What Flux writes on everything a Kustomization applies, other Kustomizations included. */
export const appliedBy = (name: string): Record<string, string> => ({
	'kustomize.toolkit.fluxcd.io/name': name,
	'kustomize.toolkit.fluxcd.io/namespace': 'flux-system'
});

/**
 * A world under construction: objects are written in the order a person would
 * describe the cluster, and laid down in that order.
 */
export class World {
	readonly seeds: Seed[] = [];
	readonly now: number;

	constructor(now: number) {
		this.now = now;
	}

	add(
		kind: string,
		apiVersion: string,
		type: string,
		metadata: {
			name: string;
			namespace?: string;
			labels?: Record<string, string>;
			annotations?: Record<string, string>;
		},
		age: number,
		body: Record<string, unknown> = {}
	): this {
		this.seeds.push({
			kind,
			object: {
				apiVersion,
				kind: type,
				metadata: { ...metadata, generation: 1, creationTimestamp: ago(this.now, age) } as never,
				...body
			}
		});
		return this;
	}

	namespace(name: string, age: number): this {
		return this.add(
			'/namespaces',
			'v1',
			'Namespace',
			{ name, labels: { 'kubernetes.io/metadata.name': name } },
			age,
			{ spec: { finalizers: ['kubernetes'] }, status: { phase: 'Active' } }
		);
	}

	node(
		name: string,
		role: 'control-plane' | 'worker',
		address: string,
		size: { cpu: string; memory: string; disk: string },
		age: number
	): this {
		const labels: Record<string, string> = {
			'kubernetes.io/hostname': name,
			'kubernetes.io/arch': 'amd64',
			'kubernetes.io/os': 'linux'
		};
		if (role === 'control-plane') labels['node-role.kubernetes.io/control-plane'] = '';
		const capacity = {
			cpu: size.cpu,
			memory: size.memory,
			'ephemeral-storage': size.disk,
			pods: '110'
		};
		return this.add('/nodes', 'v1', 'Node', { name, labels }, age, {
			spec:
				role === 'control-plane'
					? { taints: [{ key: 'node-role.kubernetes.io/control-plane', effect: 'NoSchedule' }] }
					: {},
			status: {
				capacity,
				allocatable: capacity,
				addresses: [
					{ type: 'InternalIP', address },
					{ type: 'Hostname', address: name }
				],
				nodeInfo: {
					kubeletVersion: 'v1.34.2',
					osImage: 'Debian GNU/Linux 13 (trixie)',
					kernelVersion: '6.12.57-amd64',
					containerRuntimeVersion: 'containerd://2.1.5',
					architecture: 'amd64'
				},
				conditions: []
			}
		});
	}

	#template(app: App) {
		return {
			metadata: { labels: { 'app.kubernetes.io/name': app.name } },
			spec: {
				containers: [
					{
						name: app.name,
						image: app.image,
						imagePullPolicy: 'IfNotPresent',
						...(app.port ? { ports: [{ name: 'http', containerPort: app.port }] } : {}),
						...(app.env ? { env: app.env } : {}),
						resources: {
							requests: { cpu: app.cpu ?? '50m', memory: app.memory ?? '64Mi' },
							limits: { memory: app.limit ?? '256Mi' }
						},
						...(app.claim ? { volumeMounts: [{ name: 'data', mountPath: '/data' }] } : {})
					}
				],
				...(app.claim
					? { volumes: [{ name: 'data', persistentVolumeClaim: { claimName: app.claim } }] }
					: {}),
				...(app.tolerations ? { tolerations: app.tolerations } : {}),
				restartPolicy: 'Always',
				terminationGracePeriodSeconds: 30
			}
		};
	}

	#labels(app: App): Record<string, string> {
		return {
			'app.kubernetes.io/name': app.name,
			...(app.from ? appliedBy(app.from) : {}),
			...(app.release
				? {
						'helm.toolkit.fluxcd.io/name': app.release,
						'helm.toolkit.fluxcd.io/namespace': app.namespace
					}
				: {})
		};
	}

	workload(type: 'Deployment' | 'StatefulSet' | 'DaemonSet', app: App): this {
		const { namespace, name } = app;
		const selector = { 'app.kubernetes.io/name': name };
		this.add(
			`apps/${type.toLowerCase()}s`,
			'apps/v1',
			type,
			{ namespace, name, labels: this.#labels(app) },
			app.age,
			{
				spec: {
					...(type === 'DaemonSet' ? {} : { replicas: app.replicas ?? 1 }),
					...(type === 'Deployment'
						? {
								strategy: {
									type: 'RollingUpdate',
									rollingUpdate: { maxSurge: 1, maxUnavailable: 0 }
								}
							}
						: {}),
					selector: { matchLabels: selector },
					template: this.#template(app)
				},
				status: {}
			}
		);
		if (app.port) {
			this.add(
				'/services',
				'v1',
				'Service',
				{ namespace, name, labels: this.#labels(app) },
				app.age,
				{
					spec: {
						type: 'ClusterIP',
						clusterIP: `10.96.${this.seeds.length % 200}.${20 + ((name.length * 7) % 200)}`,
						ports: [{ name: 'http', port: 80, targetPort: app.port, protocol: 'TCP' }],
						selector
					},
					status: { loadBalancer: {} }
				}
			);
		}
		return this;
	}

	deployment = (app: App): this => this.workload('Deployment', app);

	claim(
		namespace: string,
		name: string,
		size: string,
		age: number,
		storageClassName?: string
	): this {
		return this.add(
			'/persistentvolumeclaims',
			'v1',
			'PersistentVolumeClaim',
			{ namespace, name },
			age,
			{
				spec: {
					accessModes: ['ReadWriteOnce'],
					resources: { requests: { storage: size } },
					...(storageClassName ? { storageClassName } : {})
				},
				status: { phase: 'Pending' }
			}
		);
	}

	configMap(namespace: string, name: string, data: Record<string, string>, age: number): this {
		return this.add('/configmaps', 'v1', 'ConfigMap', { namespace, name }, age, { data });
	}

	/** `data`: key in the Secret → [path, property] in the vault. */
	externalSecret(
		namespace: string,
		name: string,
		age: number,
		data: Record<string, [string, string]>
	): this {
		return this.add(
			'external-secrets.io/externalsecrets',
			'external-secrets.io/v1',
			'ExternalSecret',
			{ namespace, name },
			age,
			{
				spec: {
					refreshInterval: '1h',
					secretStoreRef: { kind: 'ClusterSecretStore', name: 'vault' },
					target: { name, creationPolicy: 'Owner' },
					data: Object.entries(data).map(([secretKey, [key, property]]) => ({
						secretKey,
						remoteRef: { key, property }
					}))
				}
			}
		);
	}

	site(namespace: string, name: string, host: string, age: number, address: string): this {
		return this.add(
			'networking.k8s.io/ingresses',
			'networking.k8s.io/v1',
			'Ingress',
			{ namespace, name },
			age,
			{
				spec: {
					ingressClassName: 'traefik',
					tls: [{ hosts: [host], secretName: `${name}-tls` }],
					rules: [
						{
							host,
							http: {
								paths: [
									{
										path: '/',
										pathType: 'Prefix',
										backend: { service: { name, port: { number: 80 } } }
									}
								]
							}
						}
					]
				},
				status: { loadBalancer: { ingress: [{ ip: address }] } }
			}
		);
	}

	certificate(namespace: string, name: string, host: string, age: number): this {
		return this.add(
			'cert-manager.io/certificates',
			'cert-manager.io/v1',
			'Certificate',
			{ namespace, name },
			age,
			{
				spec: {
					secretName: name,
					dnsNames: [host],
					issuerRef: { kind: 'ClusterIssuer', name: 'public-acme' }
				}
			}
		);
	}

	kustomization(name: string, age: number, spec: Record<string, unknown> = {}): this {
		return this.add(
			'kustomize.toolkit.fluxcd.io/kustomizations',
			'kustomize.toolkit.fluxcd.io/v1',
			'Kustomization',
			{ namespace: 'flux-system', name, labels: appliedBy('flux-system') },
			age,
			{
				spec: {
					interval: '10m',
					path: `./apps/${name}`,
					prune: true,
					sourceRef: { kind: 'GitRepository', name: 'fleet' },
					...spec
				}
			}
		);
	}

	cron(
		namespace: string,
		name: string,
		schedule: string,
		image: string,
		age: number,
		last: number
	): this {
		return this.add('batch/cronjobs', 'batch/v1', 'CronJob', { namespace, name }, age, {
			spec: {
				schedule,
				concurrencyPolicy: 'Forbid',
				successfulJobsHistoryLimit: 3,
				jobTemplate: { spec: { template: this.job(name, image) } }
			},
			status: { lastScheduleTime: stamp(this.now - last * 60_000) }
		});
	}

	/** Pod template of a Job: same shape as an application's, minus the service. */
	job(name: string, image: string) {
		const template = this.#template({ namespace: '', name, image, age: 0, limit: '128Mi' });
		template.spec.restartPolicy = 'Never';
		return template;
	}
}
