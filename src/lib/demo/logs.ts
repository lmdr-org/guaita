import type { KubeObject } from '$lib/kube/types';
import { fraction, hash } from './random';

/**
 * Log lines, computed from the pod and the second they belong to.
 *
 * Nothing is stored: the lines a `follow` prints are the ones a later read of
 * the same minute will find, as with a real log file.
 */

/** One line every so many seconds, on average. */
const EVERY = 3;

const pick = <T>(list: T[], seed: string): T => list[hash(seed) % list.length];

const PORTS = ['North Quay', 'South Pier', 'Gull Island', 'Marsh End', 'Old Harbour'];
const PATHS = ['/crossings', '/crossings/today', '/fares', '/seats', '/basket', '/tides'];

type Voice = (seed: string) => string;

const web: Voice = (s) => {
	const status = fraction(`${s}s`) > 0.96 ? 404 : 200;
	const level = status === 404 ? 'warn' : 'info';
	return `level=${level} msg="request served" method=GET path=${pick(PATHS, `${s}p`)} status=${status} duration=${2 + (hash(`${s}d`) % 88)}ms`;
};

const VOICES: Record<string, Voice> = {
	planner: (s) =>
		`level=info msg="crossing planned" from="${pick(PORTS, `${s}a`)}" to="${pick(PORTS, `${s}b`)}" candidates=${120 + (hash(s) % 900)} heap=${1150 + (hash(`${s}h`) % 80)}Mi`,
	refresh: (s) =>
		`level=info msg="tide table refreshed" port="${pick(PORTS, s)}" height=${(1 + 4 * fraction(s)).toFixed(2)}m`,
	database: (s) =>
		`LOG:  checkpoint complete: wrote ${hash(s) % 400} buffers (${(fraction(s) * 2).toFixed(1)}%); write=${(fraction(`${s}w`) * 9).toFixed(3)} s, sync=0.00${hash(s) % 9} s`,
	sessions: (s) =>
		`* ${40 + (hash(s) % 200)} changes in 60 seconds. Saving... Background saving terminated with success`,
	coredns: (s) =>
		`[INFO] 10.244.1.${hash(s) % 250}:${30000 + (hash(s) % 9000)} - ${hash(s) % 65535} "A IN ${pick(['database.booking', 'gateway.payments', 'sessions.booking'], s)}.svc.cluster.local. udp 58 false 512" NOERROR qr,aa,rd 114 0.000${hash(s) % 900}s`,
	prometheus: (s) =>
		`level=info component=tsdb msg="write block completed" series=${18_000 + (hash(s) % 4000)} duration=${(fraction(s) * 3).toFixed(2)}s`,
	'node-exporter': () => 'level=info msg="scrape served" collector=all',
	'external-secrets': (s) =>
		`{"level":"info","controller":"externalsecret","msg":"reconciled secret","namespace":"${pick(['booking', 'payments', 'crew'], s)}"}`,
	'cert-manager': (s) =>
		fraction(s) > 0.5
			? 'I sync.go:208] "re-queuing item due to waiting on challenge" key="timetable/planner-tls"'
			: 'I controller.go:164] "certificate is up to date" key="booking/web-tls"',
	'kustomize-controller': (s) =>
		`{"level":"info","controller":"kustomization","msg":"server-side apply completed","Kustomization":{"name":"${pick(['platform', 'crew', 'notices', 'timetable'], s)}","namespace":"flux-system"}}`,
	beacon: () => 'level=info msg="lamp turned" period=15s visible=true',
	weather: (s) =>
		`level=info msg="reading stored" wind=${hash(s) % 48}kn pressure=${990 + (hash(s) % 40)}hPa`
};

/** What each doomed run prints before it is killed, and it says why. */
const LAST_WORDS: Record<string, string[]> = {
	ledger: [
		'level=info msg="ledger 4.0.2 starting" workers=8',
		'level=info msg="opening journal" entries=2841907',
		'level=info msg="loading journal in memory" loaded=812000 heap=94Mi',
		'level=info msg="loading journal in memory" loaded=1604000 heap=181Mi',
		'level=warn msg="heap close to the container limit" heap=239Mi limit=256Mi',
		'level=info msg="loading journal in memory" loaded=2190000 heap=252Mi'
	],
	digest: [
		'level=info msg="digest starting" recipients=1204',
		'level=error msg="cannot reach mailer" url=http://mailer.notices.svc.cluster.local attempt=1 err="connection refused"',
		'level=error msg="cannot reach mailer" url=http://mailer.notices.svc.cluster.local attempt=2 err="connection refused"',
		'level=error msg="cannot reach mailer" url=http://mailer.notices.svc.cluster.local attempt=3 err="connection refused"',
		'level=fatal msg="giving up, nothing was sent"'
	]
};

export type Line = { at: number; text: string };

type Status = {
	name: string;
	state?: {
		running?: { startedAt: string };
		terminated?: { startedAt: string; finishedAt: string };
		waiting?: { reason: string };
	};
	lastState?: { terminated?: { startedAt: string; finishedAt: string } };
};

/** Lines a container printed in a window, oldest first. */
export function linesBetween(pod: KubeObject, container: string, from: number, to: number): Line[] {
	const voice = VOICES[container] ?? web;
	const lines: Line[] = [];
	for (let slot = Math.ceil(from / (EVERY * 1000)); slot * EVERY * 1000 <= to; slot++) {
		const seed = `${pod.metadata.uid}/${container}/${slot}`;
		if (fraction(seed) > 0.8) continue;
		lines.push({ at: slot * EVERY * 1000 + (hash(seed) % 900), text: voice(seed) });
	}
	return lines;
}

/**
 * The log of a container as it stands, or the reason there is none — in the
 * kubelet's words, since that is what the viewer shows.
 */
export function logOf(
	pod: KubeObject,
	container: string,
	options: { previous?: boolean; tail: number; since?: number; now: number }
): { lines: Line[]; live: boolean } | { refused: string } {
	const status = ((pod.status?.containerStatuses ?? []) as Status[]).find(
		(c) => c.name === container
	);
	const name = pod.metadata.name;
	const last = status?.lastState?.terminated;
	if (options.previous && !last) {
		return { refused: `previous terminated container "${container}" in pod "${name}" not found` };
	}

	const ended =
		options.previous || !status?.state?.running ? (last ?? status?.state?.terminated) : undefined;
	if (ended) {
		const words = LAST_WORDS[container];
		const start = Date.parse(ended.startedAt);
		const end = Date.parse(ended.finishedAt);
		const lines = words
			? words.map((text, i) => ({ at: start + ((end - start) * i) / words.length, text }))
			: linesBetween(pod, container, start, end);
		return { lines: lines.slice(-options.tail), live: false };
	}
	if (!status?.state?.running) {
		const reason = status?.state?.waiting?.reason ?? 'ContainerCreating';
		return {
			refused: `container "${container}" in pod "${name}" is waiting to start: ${
				reason === 'ImagePullBackOff' ? 'trying and failing to pull image' : reason
			}`
		};
	}

	const started = Date.parse(status.state.running.startedAt);
	const window = Math.min(options.tail * EVERY * 2000, 6 * 3_600_000);
	const from = Math.max(started, options.now - (options.since ? options.since * 1000 : window));
	return {
		lines: linesBetween(pod, container, from, options.now).slice(-options.tail),
		live: true
	};
}
