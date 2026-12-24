import { World } from './build';
import type { Facts } from './controllers';

/**
 * The same company's small cluster: one machine, nothing broken, no
 * metrics-server and no Flux.
 *
 * It is here for the two sentences the first cluster can never show: "all
 * clear", and "no live usage, this is what the pods asked for".
 */

const image = (tag: string, cpu: number, memory: number) => ({ tags: [tag], cpu, memory, boot: 5 });

export const lighthouseFacts: Facts = {
	images: {
		'registry.k8s.io/coredns/coredns': image('v1.12.1', 0.02, 41),
		'docker.io/library/traefik': image('v3.5', 0.03, 84),
		'registry.saltmarsh.example/lamp/beacon': image('1.0.0', 0.01, 32),
		'registry.saltmarsh.example/lamp/weather': image('0.9.2', 0.02, 57)
	},
	vault: {},
	dns: [],
	charts: {},
	placement: {},
	pastRestarts: {}
};

export function lighthouse(now: number): World {
	const w = new World(now);
	const everywhere = [{ key: 'node-role.kubernetes.io/control-plane', operator: 'Exists' }];
	for (const [name, age] of [
		['default', 610],
		['kube-system', 610],
		['ingress', 608],
		['lamp', 540]
	] as const)
		w.namespace(name, age);

	w.node('lamp-1', 'control-plane', '198.51.100.7', { cpu: '4', memory: '4Gi', disk: '58Gi' }, 610);
	w.add(
		'storage.k8s.io/storageclasses',
		'storage.k8s.io/v1',
		'StorageClass',
		{
			name: 'local-disk',
			annotations: { 'storageclass.kubernetes.io/is-default-class': 'true' }
		},
		610,
		{
			provisioner: 'csi.saltmarsh.example',
			reclaimPolicy: 'Delete',
			volumeBindingMode: 'Immediate'
		}
	);
	return w
		.deployment({
			namespace: 'kube-system',
			name: 'coredns',
			image: 'registry.k8s.io/coredns/coredns:v1.12.1',
			age: 610,
			cpu: '100m',
			memory: '70Mi',
			port: 53,
			tolerations: everywhere
		})
		.workload('DaemonSet', {
			namespace: 'ingress',
			name: 'traefik',
			image: 'docker.io/library/traefik:v3.5',
			age: 608,
			cpu: '100m',
			memory: '96Mi',
			port: 8000,
			tolerations: everywhere
		})
		.deployment({
			namespace: 'lamp',
			name: 'beacon',
			image: 'registry.saltmarsh.example/lamp/beacon:1.0.0',
			age: 540,
			port: 8080,
			tolerations: everywhere
		})
		.deployment({
			namespace: 'lamp',
			name: 'weather',
			image: 'registry.saltmarsh.example/lamp/weather:0.9.2',
			age: 212,
			port: 8080,
			claim: 'readings',
			tolerations: everywhere
		})
		.claim('lamp', 'readings', '5Gi', 540);
}
