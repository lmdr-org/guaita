import { age } from './format';
import type { KubeObject } from './types';

/**
 * `progressing` is separate from `warn` because the two call for opposite
 * reactions: a rollout in flight is something you watch, a pod NotReady for
 * ten minutes is something you act on.
 */
export type Tone = 'ok' | 'progressing' | 'warn' | 'error' | 'unknown';

export type Health = {
	tone: Tone;
	/** Short, meant for a badge: `Running`, `CrashLoopBackOff`, `2/3`. */
	label: string;
	/** One sentence, shown on the home screen and in the detail view. */
	detail?: string;
};

const BAD_WAITING = new Set([
	'CrashLoopBackOff',
	'ImagePullBackOff',
	'ErrImagePull',
	'CreateContainerConfigError',
	'CreateContainerError',
	'InvalidImageName',
	'RunContainerError'
]);

type ContainerStatus = {
	name: string;
	ready?: boolean;
	restartCount?: number;
	state?: {
		waiting?: { reason?: string; message?: string };
		terminated?: { reason?: string; exitCode?: number };
	};
	lastState?: {
		terminated?: { reason?: string; exitCode?: number; finishedAt?: string };
	};
};

/**
 * How recent a restart has to be to still mean something.
 *
 * A restart *count* is a terrible signal on its own: a cluster that has been up
 * for months collects a dozen restarts per pod from node reboots, and flagging
 * all of them buries the one pod that is actually failing right now. What
 * matters is whether it happened recently enough to still be the story.
 */
const RESTART_WINDOW_MS = 60 * 60 * 1000;

/** How long a pod may take to start before not having started is news. */
const STARTING_MS = 2 * 60 * 1000;

type Condition = {
	type: string;
	status: string;
	reason?: string;
	message?: string;
	lastTransitionTime?: string;
};

function pod(obj: KubeObject): Health {
	if (obj.metadata.deletionTimestamp) {
		return { tone: 'progressing', label: 'Terminating' };
	}

	const phase: string = obj.status?.phase ?? 'Unknown';
	const containers: ContainerStatus[] = [
		...(obj.status?.initContainerStatuses ?? []),
		...(obj.status?.containerStatuses ?? [])
	];

	const stuck = containers.find((c) => BAD_WAITING.has(c.state?.waiting?.reason ?? ''));
	if (stuck) {
		return {
			tone: 'error',
			label: stuck.state!.waiting!.reason!,
			detail: `${stuck.name}: ${stuck.state?.waiting?.message ?? stuck.state!.waiting!.reason}`
		};
	}

	if (phase === 'Failed') {
		return { tone: 'error', label: 'Failed', detail: obj.status?.message ?? obj.status?.reason };
	}
	// A Job pod that finished cleanly is not a problem: neither bright green
	// nor an alert. `ok` with a clear label is enough.
	if (phase === 'Succeeded') return { tone: 'ok', label: 'Completed' };

	const main: ContainerStatus[] = obj.status?.containerStatuses ?? [];
	const ready = main.filter((c) => c.ready).length;
	const total = main.length || (obj.spec?.containers?.length ?? 0);
	const restarts = containers.reduce((n, c) => n + (c.restartCount ?? 0), 0);

	if (phase === 'Pending') {
		const unschedulable = (obj.status?.conditions as Condition[] | undefined)?.find(
			(c) => c.type === 'PodScheduled' && c.status === 'False'
		);
		// A pod spends its first seconds here whatever happens next: an alert for
		// each one would light the home screen up on every rollout and every Job.
		// Past two minutes it is waiting on something, and that is worth a look.
		const born = Date.parse(obj.metadata.creationTimestamp ?? '');
		if (!unschedulable && Date.now() - born < STARTING_MS) {
			return { tone: 'progressing', label: containers[0]?.state?.waiting?.reason ?? 'Pending' };
		}
		return {
			tone: 'warn',
			label: 'Pending',
			detail: unschedulable?.message ?? unschedulable?.reason
		};
	}

	if (phase === 'Running' && total > 0 && ready < total) {
		return { tone: 'warn', label: `${ready}/${total}`, detail: 'Containers not ready' };
	}

	if (restarts > 0) {
		const lastRestart = containers.reduce((latest, c) => {
			const at = Date.parse(c.lastState?.terminated?.finishedAt ?? '');
			return Number.isNaN(at) ? latest : Math.max(latest, at);
		}, 0);
		const recent = lastRestart > 0 && Date.now() - lastRestart < RESTART_WINDOW_MS;
		const plural = `${restarts} restart${restarts > 1 ? 's' : ''}`;

		return recent
			? { tone: 'warn', label: 'Running', detail: `restarted ${age(lastRestart)} ago · ${plural}` }
			: { tone: 'ok', label: 'Running', detail: plural };
	}

	return phase === 'Running' ? { tone: 'ok', label: 'Running' } : { tone: 'unknown', label: phase };
}

function workload(obj: KubeObject): Health {
	const s = obj.status ?? {};
	const desired: number =
		obj.kind === 'DaemonSet' ? (s.desiredNumberScheduled ?? 0) : (obj.spec?.replicas ?? 0);
	const ready: number = obj.kind === 'DaemonSet' ? (s.numberReady ?? 0) : (s.readyReplicas ?? 0);

	if (obj.spec?.suspend) return { tone: 'unknown', label: 'Suspended' };
	if (desired === 0) return { tone: 'unknown', label: '0/0', detail: 'Scaled to zero' };
	if (ready === 0) return { tone: 'error', label: `0/${desired}`, detail: 'No replica ready' };
	if (ready < desired) {
		return { tone: 'progressing', label: `${ready}/${desired}`, detail: 'Rolling out' };
	}
	return { tone: 'ok', label: `${ready}/${desired}` };
}

function node(obj: KubeObject): Health {
	const conditions: Condition[] = obj.status?.conditions ?? [];
	const ready = conditions.find((c) => c.type === 'Ready');

	if (ready?.status !== 'True') {
		return { tone: 'error', label: 'NotReady', detail: ready?.message ?? ready?.reason };
	}
	// Pressure conditions are true when things are bad — the opposite of the
	// usual convention. A node under pressure is still Ready, but it is the
	// reason the next pods will stay Pending.
	const pressure = conditions.find(
		(c) => c.type !== 'Ready' && c.status === 'True' && c.type.endsWith('Pressure')
	);
	if (pressure) return { tone: 'warn', label: pressure.type, detail: pressure.message };
	if (obj.spec?.unschedulable) {
		return { tone: 'warn', label: 'SchedulingDisabled', detail: 'Node cordoned' };
	}
	return { tone: 'ok', label: 'Ready' };
}

function job(obj: KubeObject): Health {
	const s = obj.status ?? {};
	if (s.failed) return { tone: 'error', label: 'Failed', detail: `${s.failed} failure(s)` };
	if (s.succeeded) return { tone: 'ok', label: 'Complete' };
	if (s.active) return { tone: 'progressing', label: 'Active' };
	return { tone: 'unknown', label: 'Pending' };
}

/**
 * Condition-bearing resources: Flux, cert-manager, Longhorn, most CRDs.
 * `Ready` is the dominant convention; `Available` covers Deployments.
 */
function byConditions(obj: KubeObject): Health | undefined {
	const conditions: Condition[] = obj.status?.conditions ?? [];
	if (!conditions.length) return undefined;

	if (obj.spec?.suspend === true) return { tone: 'unknown', label: 'Suspended' };

	const primary =
		conditions.find((c) => c.type === 'Ready') ?? conditions.find((c) => c.type === 'Available');
	if (!primary) return undefined;

	if (primary.status === 'True') return { tone: 'ok', label: primary.reason ?? 'Ready' };
	if (primary.status === 'Unknown') {
		return { tone: 'progressing', label: primary.reason ?? 'Progressing', detail: primary.message };
	}
	// Flux reports an in-flight reconciliation as Ready=False/Progressing:
	// treating that as an error would make the home screen flash on every
	// successful reconciliation.
	const progressing = /progress|reconcil|pending/i.test(primary.reason ?? '');
	return {
		tone: progressing ? 'progressing' : 'error',
		label: primary.reason ?? 'NotReady',
		detail: primary.message
	};
}

/**
 * Health of an object, whatever its type.
 *
 * Order matters: types with their own semantics come before the generic
 * condition reading, which is the safety net for unknown CRDs.
 */
export function healthOf(obj: KubeObject): Health {
	switch (obj.kind) {
		case 'Pod':
			return pod(obj);
		case 'Deployment':
		case 'StatefulSet':
		case 'ReplicaSet':
		case 'DaemonSet':
			return workload(obj);
		case 'Node':
			return node(obj);
		case 'Job':
			return job(obj);
		case 'Event':
			return obj.type === 'Warning'
				? { tone: 'warn', label: obj.reason ?? 'Warning', detail: obj.message }
				: { tone: 'ok', label: obj.reason ?? 'Normal', detail: obj.message };
		case 'PersistentVolumeClaim':
			return obj.status?.phase === 'Bound'
				? { tone: 'ok', label: 'Bound' }
				: { tone: 'warn', label: obj.status?.phase ?? 'Unknown' };
		case 'Namespace':
			return obj.status?.phase === 'Active'
				? { tone: 'ok', label: 'Active' }
				: { tone: 'warn', label: obj.status?.phase ?? 'Unknown' };
	}

	if (obj.metadata.deletionTimestamp) return { tone: 'progressing', label: 'Terminating' };
	return byConditions(obj) ?? { tone: 'unknown', label: '' };
}

/** Does an object deserve a place on the "what's wrong" screen? */
export function isUnhealthy(obj: KubeObject): boolean {
	const tone = healthOf(obj).tone;
	return tone === 'error' || tone === 'warn';
}

/** Tailwind text class, for the cases where a badge would be too heavy. */
export function toneClass(tone: Tone): string {
	switch (tone) {
		case 'ok':
			return 'text-success';
		case 'warn':
			return 'text-warning';
		case 'error':
			return 'text-destructive';
		case 'progressing':
			return 'text-primary';
		default:
			return 'text-muted-foreground';
	}
}

/* -------------------------------------------------------------------------
 * Health inferred from a Table API row
 *
 * In table mode all we get is partial metadata: the full status is not there.
 * But the apiserver has already done the rendering work and put the essentials
 * in the columns — exactly what a human reads in front of `kubectl get`. So we
 * read the same columns.
 * ------------------------------------------------------------------------- */

const CELL_ERROR = [
	'crashloopbackoff',
	'imagepullbackoff',
	'errimagepull',
	'errimageneverpull',
	'createcontainerconfigerror',
	'createcontainererror',
	'invalidimagename',
	'runcontainererror',
	'error',
	'failed',
	'evicted',
	'oomkilled',
	'notready',
	'unhealthy',
	'backoff',
	'deadlineexceeded',
	'installfailed',
	'upgradefailed',
	'buildfailed'
];

const CELL_PROGRESSING = [
	'terminating',
	'containercreating',
	'podinitializing',
	'podscheduled',
	'progressing',
	'reconciling',
	'installing',
	'upgrading',
	'notyetstarted'
];

const CELL_WARN = ['pending', 'unknown', 'waiting', 'lost', 'released', 'degraded'];

const CELL_OK = [
	'running',
	'completed',
	'succeeded',
	'bound',
	'active',
	'ready',
	'true',
	'healthy'
];

/** `2/3`, `0/1`, `3/3` — kubectl's READY column. */
function ratioTone(text: string): Tone | undefined {
	const m = /^(\d+)\/(\d+)$/.exec(text);
	if (!m) return undefined;
	const [ready, total] = [Number(m[1]), Number(m[2])];
	if (total === 0) return 'unknown';
	if (ready === 0) return 'error';
	return ready < total ? 'warn' : 'ok';
}

function cellTone(text: string): Tone | undefined {
	const t = text.trim().toLowerCase();
	if (!t || t === '<none>') return undefined;
	// `Init:0/2` and `Init:CrashLoopBackOff`: the prefix carries the meaning.
	if (t.startsWith('init:')) return cellTone(t.slice(5)) ?? 'progressing';
	if (t === 'false') return 'error';
	if (CELL_ERROR.some((k) => t.includes(k))) return 'error';
	if (CELL_PROGRESSING.some((k) => t.includes(k))) return 'progressing';
	if (CELL_WARN.some((k) => t === k)) return 'warn';
	if (CELL_OK.some((k) => t === k)) return 'ok';
	return ratioTone(t);
}

const SEVERITY: Record<Tone, number> = { error: 4, warn: 3, progressing: 2, unknown: 1, ok: 0 };

/**
 * Tone of a table row, inferred from its status columns.
 *
 * The worst column wins: a pod that says `Running` but whose READY column
 * reads `1/2` is not healthy, and READY is the column saying so.
 */
/**
 * The `Restarts` column, which the apiserver renders as `20 (12m ago)`.
 *
 * A restart count alone is history — a cluster up for months collects them from
 * node reboots. The parenthetical is what carries the signal, and it is the
 * only place the table exposes it: without reading it, the list cannot see a
 * pod that fell over minutes ago while the overview, which reads the object,
 * can. Same one-hour window as the object rule, so the two views agree.
 */
function restartsTone(text: string): Tone | undefined {
	const m = /^(\d+)\s*\(([^)]+)\s+ago\)$/.exec(text.trim());
	if (!m || Number(m[1]) === 0) return undefined;
	return recentAge(m[2]) ? 'warn' : undefined;
}

/** True when a rendered age like `12m`, `6d23h` or `45s` is under an hour. */
function recentAge(text: string): boolean {
	const units: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400, y: 31_536_000 };
	let seconds = 0;
	for (const [, n, unit] of text.matchAll(/(\d+)([smhdy])/g)) {
		seconds += Number(n) * (units[unit] ?? 0);
	}
	return seconds > 0 && seconds < 3600;
}

/** Statuses that end a lifecycle: nothing is expected to be ready afterwards. */
const TERMINAL_OK = ['completed', 'succeeded'];

export function toneFromCells(
	columnNames: string[],
	cells: Array<string | number | boolean | null>
): Health {
	let worst: Tone | undefined;
	let label = '';

	// A finished pod reports `Ready 0/1` for the rest of its existence, because
	// its container has exited — which is the point, not a failure. Taking the
	// worst cell across columns let that ratio outvote a `Status` of
	// `Completed`, and the list flagged every successful Job run as an error
	// while the overview, which reads the object, correctly called it fine.
	for (let i = 0; i < columnNames.length; i++) {
		const name = columnNames[i].toLowerCase();
		if (!['status', 'phase', 'state'].includes(name)) continue;
		const text = String(cells[i] ?? '')
			.trim()
			.toLowerCase();
		if (TERMINAL_OK.includes(text)) return { tone: 'ok', label: String(cells[i]) };
	}

	for (let i = 0; i < columnNames.length; i++) {
		const name = columnNames[i].toLowerCase();
		if (name === 'restarts') {
			const tone = restartsTone(String(cells[i] ?? ''));
			if (tone && (worst === undefined || SEVERITY[tone] > SEVERITY[worst])) {
				worst = tone;
				label = String(cells[i]);
			}
			continue;
		}
		if (!['status', 'phase', 'state', 'ready', 'available', 'suspended'].includes(name)) continue;

		const raw = cells[i];
		if (raw === null || raw === undefined) continue;
		const text = String(raw);

		if (name === 'suspended' && text.toLowerCase() === 'true') {
			return { tone: 'unknown', label: 'Suspended' };
		}

		const tone = cellTone(text);
		if (!tone) continue;
		if (worst === undefined || SEVERITY[tone] > SEVERITY[worst]) {
			worst = tone;
			label = text;
		}
	}

	return { tone: worst ?? 'unknown', label };
}
