import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGraph, chainAround, idOf, type Graph } from './graph.ts';
import type { KubeObject } from './types.ts';

const make = (
	kind: string,
	namespace: string | undefined,
	name: string,
	rest: Partial<KubeObject> & { owner?: KubeObject; labels?: Record<string, string> } = {}
): KubeObject => {
	const { owner, labels, ...body } = rest;
	return {
		kind,
		metadata: {
			name,
			namespace,
			uid: idOf(kind, namespace, name),
			labels,
			...(owner
				? {
						ownerReferences: [
							{ kind: owner.kind!, name: owner.metadata.name, uid: owner.metadata.uid! }
						]
					}
				: {})
		},
		...body
	} as KubeObject;
};

const ks = (name: string, by = 'flux-system') =>
	make('Kustomization', 'flux-system', name, {
		labels: from(by),
		spec: { sourceRef: { kind: 'GitRepository', name: 'fleet' } }
	});
const from = (name: string) => ({
	'kustomize.toolkit.fluxcd.io/name': name,
	'kustomize.toolkit.fluxcd.io/namespace': 'flux-system'
});

/** A deployment, its live and its former revision, and the pod it runs. */
function app(namespace: string, name: string, labels: Record<string, string>, spec = {}) {
	const deployment = make('Deployment', namespace, name, {
		labels,
		spec: { replicas: 1 },
		status: { replicas: 1, readyReplicas: 1, updatedReplicas: 1, availableReplicas: 1 }
	});
	const live = make('ReplicaSet', namespace, `${name}-2`, {
		owner: deployment,
		spec: { replicas: 1 },
		status: { replicas: 1, readyReplicas: 1 }
	});
	const former = make('ReplicaSet', namespace, `${name}-1`, {
		owner: deployment,
		spec: { replicas: 0 },
		status: { replicas: 0 }
	});
	const pod = make('Pod', namespace, `${name}-2-x`, {
		owner: live,
		labels: { app: name },
		spec: { nodeName: 'one', containers: [], ...spec },
		status: { phase: 'Running' }
	});
	return [deployment, live, former, pod];
}

const flux = [
	make('GitRepository', 'flux-system', 'fleet', { labels: from('flux-system') }),
	make('HelmRepository', 'flux-system', 'charts'),
	ks('flux-system'),
	ks('shop'),
	ks('unrelated')
];
const release = make('HelmRelease', 'shop', 'cart', {
	labels: from('shop'),
	spec: {
		chart: {
			spec: { sourceRef: { kind: 'HelmRepository', name: 'charts', namespace: 'flux-system' } }
		}
	}
});
const byRelease = {
	'helm.toolkit.fluxcd.io/name': 'cart',
	'helm.toolkit.fluxcd.io/namespace': 'shop'
};

const names = (graph: Graph) => graph.nodes.map((n) => `${n.kind}/${n.name}`).sort();
const lines = (graph: Graph) =>
	graph.edges
		.map(
			(e) => `${e.source.replace(/\/.*\//, '/')} ${e.relation} ${e.target.replace(/\/.*\//, '/')}`
		)
		.sort();

test('a pod goes all the way up to the repository it was applied from', () => {
	const objects = [...app('shop', 'cart', byRelease), release, ...flux];
	const graph = chainAround(
		buildGraph(objects, { scope: 'shop' }),
		idOf('Pod', 'shop', 'cart-2-x')
	);

	assert.deepEqual(names(graph), [
		'Deployment/cart',
		'GitRepository/fleet',
		'HelmRelease/cart',
		'HelmRepository/charts',
		'Kustomization/flux-system',
		'Kustomization/shop',
		'Pod/cart-2-x',
		'ReplicaSet/cart-2'
	]);
	assert.ok(lines(graph).includes('Kustomization/shop applies HelmRelease/cart'));
	assert.ok(lines(graph).includes('Kustomization/flux-system applies Kustomization/shop'));
	assert.ok(lines(graph).includes('GitRepository/fleet feeds Kustomization/flux-system'));
	assert.ok(
		!graph.edges.some((e) => e.target === idOf('GitRepository', 'flux-system', 'fleet')),
		'the repository is the top, even applied by the Kustomization it feeds'
	);
});

test('a namespace shows the Flux objects behind it, and not the others', () => {
	const graph = buildGraph([...app('shop', 'cart', from('shop')), ...flux], { scope: 'shop' });
	assert.ok(names(graph).includes('Kustomization/shop'));
	assert.ok(!names(graph).includes('Kustomization/unrelated'));
	assert.ok(!names(graph).includes('HelmRepository/charts'));
});

test('old revisions are left out and counted, unless one is what the view is about', () => {
	const objects = app('shop', 'cart', {});
	const graph = buildGraph(objects);
	assert.ok(!names(graph).includes('ReplicaSet/cart-1'));
	assert.equal(graph.retired, 1);

	const rootId = idOf('ReplicaSet', 'shop', 'cart-1');
	const own = chainAround(buildGraph(objects, { rootId }), rootId);
	assert.deepEqual(names(own), ['Deployment/cart', 'ReplicaSet/cart-1']);
});

test('a ReplicaSet that cannot create its pods is not an old revision', () => {
	const deployment = make('Deployment', 'shop', 'cart');
	const stuck = make('ReplicaSet', 'shop', 'cart-3', {
		owner: deployment,
		spec: { replicas: 2 },
		status: { replicas: 0 }
	});
	assert.ok(names(buildGraph([deployment, stuck])).includes('ReplicaSet/cart-3'));
});

test('a Secret that is declared optional is not reported as missing', () => {
	const spec = {
		volumes: [{ secret: { secretName: 'extra', optional: true } }],
		containers: [{ envFrom: [{ secretRef: { name: 'needed' } }] }]
	};
	const graph = buildGraph(app('shop', 'cart', {}, spec), { complete: ['Secret'] });
	assert.deepEqual(
		graph.nodes.filter((n) => n.missing).map((n) => n.name),
		['needed']
	);
});

test('the certificate Kubernetes puts in every pod is not drawn', () => {
	const spec = {
		volumes: [{ projected: { sources: [{ configMap: { name: 'kube-root-ca.crt' } }] } }]
	};
	const root = make('ConfigMap', 'shop', 'kube-root-ca.crt');
	assert.equal(buildGraph([...app('shop', 'cart', {}, spec), root]).nodes.length, 3);
});

test('a Secret named twice, once firmly, is needed', () => {
	const spec = {
		containers: [
			{
				envFrom: [{ secretRef: { name: 'token', optional: true } }],
				env: [{ valueFrom: { secretKeyRef: { name: 'token', key: 'a' } } }]
			}
		]
	};
	const graph = buildGraph(app('shop', 'cart', {}, spec), { complete: ['Secret'] });
	assert.equal(graph.nodes.find((n) => n.name === 'token')?.missing, true);
});

test('an Ingress serving a certificate that does not exist says so', () => {
	const ingress = make('Ingress', 'shop', 'cart', { spec: { tls: [{ secretName: 'cart-tls' }] } });
	const graph = buildGraph([ingress], { complete: ['Secret'], scope: 'shop' });
	assert.equal(graph.nodes.find((n) => n.kind === 'Secret')?.missing, true);
});

test('nothing is said to be missing from a namespace that was not read', () => {
	const route = make('HTTPRoute', 'shop', 'cart', {
		spec: { rules: [{ backendRefs: [{ name: 'api', namespace: 'elsewhere' }, { name: 'gone' }] }] }
	});
	const graph = buildGraph([route], { complete: ['Service'], scope: 'shop' });
	assert.deepEqual(names(graph), ['HTTPRoute/cart', 'Service/gone']);
});

test('the pod brings what writes the Secret it mounts, not who else mounts it', () => {
	const spec = { containers: [{ envFrom: [{ secretRef: { name: 'cart' } }] }] };
	const external = make('ExternalSecret', 'shop', 'cart', { labels: from('shop') });
	const objects = [
		...app('shop', 'cart', from('shop'), spec),
		...app('shop', 'other', from('shop'), spec),
		external,
		make('Secret', 'shop', 'cart', { owner: external }),
		...flux
	];
	const graph = chainAround(
		buildGraph(objects, { scope: 'shop' }),
		idOf('Pod', 'shop', 'cart-2-x')
	);
	assert.ok(names(graph).includes('ExternalSecret/cart'));
	assert.ok(!names(graph).includes('Pod/other-2-x'));
	// Owned and named: two reasons, one line.
	assert.equal(graph.edges.filter((e) => e.target === idOf('Secret', 'shop', 'cart')).length, 2);
});

test('a Service brings the workload behind the pods it selects', () => {
	const service = make('Service', 'shop', 'cart', { spec: { selector: { app: 'cart' } } });
	const ingress = make('Ingress', 'shop', 'cart', {
		spec: { rules: [{ http: { paths: [{ backend: { service: { name: 'cart' } } }] } }] }
	});
	const graph = chainAround(
		buildGraph([...app('shop', 'cart', {}), service, ingress]),
		idOf('Service', 'shop', 'cart')
	);
	assert.deepEqual(names(graph), [
		'Deployment/cart',
		'Ingress/cart',
		'Pod/cart-2-x',
		'ReplicaSet/cart-2',
		'Service/cart'
	]);
});

test('going down stops at the next Kustomization', () => {
	const objects = [...app('shop', 'cart', from('shop')), ...flux];
	const graph = chainAround(
		buildGraph(objects),
		idOf('Kustomization', 'flux-system', 'flux-system')
	);
	assert.deepEqual(names(graph), [
		'GitRepository/fleet',
		'Kustomization/flux-system',
		'Kustomization/shop',
		'Kustomization/unrelated'
	]);
});

test('the cap keeps what is broken, with everything above it', () => {
	const fine = Array.from({ length: 40 }, (_, i) => app('shop', `fine-${i}`, from('shop'))).flat();
	const broken = app('shop', 'zzz', byRelease);
	broken[3].status = {
		phase: 'Running',
		containerStatuses: [{ ready: false, state: { waiting: { reason: 'CrashLoopBackOff' } } }]
	};
	const graph = buildGraph([...fine, ...broken, release, ...flux], { limit: 12 });

	// The broken chain is 8 long; a healthy one adds 3, and a second would not fit.
	assert.equal(graph.nodes.length, 11);
	assert.equal(graph.omitted, 3 * 41 + 1 + flux.length - 11);
	for (const id of [
		idOf('Pod', 'shop', 'zzz-2-x'),
		idOf('Deployment', 'shop', 'zzz'),
		idOf('HelmRelease', 'shop', 'cart'),
		idOf('Kustomization', 'flux-system', 'shop')
	]) {
		assert.ok(
			graph.nodes.some((n) => n.id === id),
			id
		);
	}
	const drawn = new Set(graph.nodes.map((n) => n.id));
	assert.ok(graph.edges.every((e) => drawn.has(e.source) && drawn.has(e.target)));
	for (const pod of graph.nodes.filter((n) => n.kind === 'Pod')) {
		assert.ok(
			graph.edges.some((e) => e.target === pod.id && e.relation === 'owns'),
			`${pod.name} is drawn with its owner`
		);
	}
});
