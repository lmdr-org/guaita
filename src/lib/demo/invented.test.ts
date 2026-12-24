import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { openHarbour, openLighthouse } from './cluster';
import { FAULTS } from './faults';
import { harbourFacts } from './harbour';
import { lighthouseFacts } from './lighthouse';
import { linesBetween, logOf } from './logs';
import { createDemoTransport } from './transport';
import { addressesIn, chosenNames, everything, hostsIn, stringsIn } from './vocabulary';

/**
 * Nothing in the demo comes from a real cluster.
 *
 * The rule is an allowlist and not a list of forbidden words: a list of what
 * must not leak would itself have to spell it out. Hosts and addresses are held
 * to the ranges reserved for documentation, names to the vocabulary below — so
 * a name pasted from a real cluster fails until somebody declares it invented.
 */

/** Saltmarsh Ferries, its machines, its applications, its Flux objects. */
const INVENTED = [
	['helm-1', 'quay-1', 'quay-2', 'pier-1', 'lamp-1'],
	['booking', 'payments', 'timetable', 'notices', 'crew', 'lamp', 'platform', 'fleet'],
	['web', 'api', 'seatmap', 'sessions', 'database', 'gateway', 'ledger', 'planner', 'import'],
	['refresh', 'mailer', 'board', 'digest', 'rota', 'photos', 'kestrel', 'beacon', 'weather'],
	['web-tls', 'planner-tls', 'rota-tls', 'prometheus-data', 'readings'],
	['replicated', 'local-disk']
].flat();

/** Public software and the namespaces it installs itself in, the same everywhere. */
const PUBLIC = [
	['default', 'kube-system', 'flux-system', 'ingress', 'monitoring'],
	['cert-manager', 'external-secrets', 'coredns', 'metrics-server', 'traefik'],
	['prometheus', 'node-exporter'],
	['kustomize-controller', 'helm-controller', 'source-controller']
].flat();

const PUBLIC_HOSTS =
	/(^|\.)(k8s\.io|kubernetes\.io|fluxcd\.io|cert-manager\.io|external-secrets\.io|docker\.io|quay\.io|ghcr\.io)$/;
const RESERVED_HOSTS = /\.(example|svc\.cluster\.local)$/;
/** `planner.yaml`, `sync.go`, `spec.data[1]`: a dot does not make a host. */
const FILES = /\.(yaml|go|crt|key)$|^spec\./;

/** RFC 5737, plus the pod and service ranges Kubernetes documents as defaults. */
const RESERVED_ADDRESSES = /^(192\.0\.2|198\.51\.100|203\.0\.113|10\.244|10\.96)\./;

const clusters = [openHarbour(), openLighthouse()];
for (const cluster of clusters) cluster.advance(30);

const spoken = new Set<string>();
for (const cluster of clusters) {
	for (const object of everything(cluster)) stringsIn(object, spoken);
	for (const pod of cluster.store.list('/pods')) {
		for (const { name } of pod.spec.containers) {
			for (const previous of [false, true]) {
				const log = logOf(pod, name, { previous, tail: 200, now: cluster.now });
				if ('lines' in log) for (const line of log.lines) spoken.add(line.text);
			}
			for (const line of linesBetween(pod, name, cluster.now - 900_000, cluster.now)) {
				spoken.add(line.text);
			}
		}
	}
}
stringsIn([harbourFacts, lighthouseFacts, FAULTS], spoken);
stringsIn(await createDemoTransport({ delay: 0 }).contexts(), spoken);

test('the demo says enough for these checks to mean something', () => {
	assert.ok(spoken.size > 800, `${spoken.size} strings`);
	const hosts = [...spoken].flatMap(hostsIn);
	assert.ok(hosts.includes('book.saltmarsh.example'));
	assert.ok([...spoken].flatMap(addressesIn).includes('192.0.2.21'));
});

test('every host is reserved for examples, or a public registry', () => {
	const strange = [...spoken]
		.flatMap(hostsIn)
		.filter((h) => !RESERVED_HOSTS.test(h) && !PUBLIC_HOSTS.test(h) && !FILES.test(h));
	assert.deepEqual([...new Set(strange)], []);
});

test('every address is reserved for documentation, or a Kubernetes default', () => {
	const strange = [...spoken].flatMap(addressesIn).filter((a) => !RESERVED_ADDRESSES.test(a));
	assert.deepEqual([...new Set(strange)], []);
});

test('every name was invented here, or belongs to public software', () => {
	const known = new Set([...INVENTED, ...PUBLIC]);
	const strange = clusters
		.flatMap((c) => [...chosenNames(c)])
		// A CronJob names its runs after the minute they were due.
		.map((name) => name.replace(/-\d{8}$/, ''))
		.filter((name) => !known.has(name));
	assert.deepEqual([...new Set(strange)], []);
});

test('every private image comes from the invented registry', () => {
	const images = [harbourFacts, lighthouseFacts].flatMap((f) => Object.keys(f.images));
	const strange = images.filter(
		(i) =>
			!/^registry\.saltmarsh\.example\//.test(i) &&
			!/^(docker\.io\/library|registry\.k8s\.io|quay\.io\/(jetstack|prometheus)|ghcr\.io\/(fluxcd|external-secrets))\//.test(
				i
			)
	);
	assert.deepEqual(strange, []);
});

test('the source itself, comments included, names no other host or address', () => {
	const directory = new URL('.', import.meta.url);
	for (const file of readdirSync(directory).filter((f) => !f.endsWith('.test.ts'))) {
		const text = readFileSync(new URL(file, directory), 'utf8');
		const hosts = [...text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)]
			.map((m) => m[1])
			.filter((h) => !RESERVED_HOSTS.test(h) && !RESERVED_ADDRESSES.test(h));
		const addresses = addressesIn(text).filter((a) => !RESERVED_ADDRESSES.test(a));
		assert.deepEqual([...hosts, ...addresses], [], file);
	}
});

test('no secret in it looks like one', () => {
	for (const cluster of clusters) {
		for (const secret of cluster.store.list('/secrets')) {
			for (const value of Object.values(secret.data as Record<string, string>)) {
				assert.match(atob(value), /^invented-for-the-demo-/);
			}
		}
	}
});
