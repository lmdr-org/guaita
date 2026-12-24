/**
 * Compares what the demo says with a live cluster, read-only.
 *
 *   KUBECONFIG=~/.kube/config node --import ./scripts/test-hooks.mjs scripts/check-demo-names.mjs
 *
 * `invented.test.ts` holds the demo to reserved names; this is the other half,
 * and it cannot be a unit test: it needs the cluster the demo must not
 * resemble. It prints what collides and nothing else, so its output can be
 * pasted without giving the cluster away.
 */
import { execFileSync } from 'node:child_process';

const { openHarbour, openLighthouse } = await import('../src/lib/demo/cluster.ts');
const { chosenNames, everything, hostsIn, addressesIn, stringsIn } =
	await import('../src/lib/demo/vocabulary.ts');

const kubectl = (...args) =>
	JSON.parse(execFileSync('kubectl', [...args, '-o', 'json'], { maxBuffer: 512 * 1024 * 1024 }));

const KINDS =
	'namespaces,nodes,pods,services,deployments,statefulsets,daemonsets,cronjobs,ingresses,persistentvolumeclaims,storageclasses';
const real = kubectl('get', KINDS, '-A').items;
const optional = [
	'kustomizations',
	'helmreleases',
	'gitrepositories',
	'certificates',
	'externalsecrets'
];
for (const kind of optional) {
	try {
		real.push(...kubectl('get', kind, '-A').items);
	} catch {
		// Not every cluster has Flux or cert-manager.
	}
}

const names = new Set(real.flatMap((o) => [o.metadata.name, o.metadata.namespace].filter(Boolean)));
const text = [...stringsIn(real.map(({ metadata, spec, status }) => ({ metadata, spec, status })))];
const hosts = new Set(text.flatMap(hostsIn));
const addresses = new Set(text.flatMap(addressesIn));
const images = new Set(
	real.flatMap((o) => (o.spec?.containers ?? []).map((c) => c.image.replace(/[:@].*$/, '')))
);

const demo = [openHarbour(), openLighthouse()];
const said = [...stringsIn(demo.flatMap(everything))];
const shared = (mine, theirs) => [...new Set(mine)].filter((x) => theirs.has(x)).sort();
const API = /(k8s|kubernetes|fluxcd|cert-manager|external-secrets)\.io$/;

const report = {
	compared: `${real.length} real objects, ${said.length} demo strings`,
	names: shared(
		demo.flatMap((c) => [...chosenNames(c)]),
		names
	),
	hosts: shared(said.flatMap(hostsIn), hosts).filter((h) => !API.test(h)),
	addresses: shared(said.flatMap(addressesIn), addresses),
	images: shared(
		said.filter((s) => /^[\w.-]+\/[\w./-]+:[\w.-]+$/.test(s)).map((s) => s.replace(/:[^:]*$/, '')),
		images
	)
};
console.log(JSON.stringify(report, null, 2));
