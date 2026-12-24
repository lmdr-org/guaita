/**
 * How much of the cluster a sweep actually read.
 *
 * The home screen counts what is broken among the objects it could list. A
 * probe the apiserver refused contributes no finding, and so does a probe that
 * found nothing wrong: counted the same way, a user with no RBAC at all reads
 * "0 failing, all clear". That is the one sentence this application must never
 * print without having looked, so every probe's outcome is kept and the verdict
 * is only given for what was read.
 *
 * Plain TypeScript with no imports: tested by `node --test`.
 */

export type ProbeOutcome =
	| { resource: string; status: 'read' }
	/** Read up to the limit of the probe: `left` objects were not looked at. */
	| { resource: string; status: 'truncated'; read: number; left: number }
	/** 401 or 403: the identity the apiserver evaluated may not list this. */
	| { resource: string; status: 'refused'; message?: string }
	/** Anything else: a 5xx, a timeout, a dropped connection. */
	| { resource: string; status: 'failed'; message?: string };

export type Coverage = {
	/** Probes attempted: the swept kinds this cluster serves. */
	total: number;
	read: number;
	refused: string[];
	failed: string[];
	/** "1000 of 1240 pods": read, but not to the end. */
	truncated: string[];
	/** The first message of each kind of failure, for the alert. */
	refusedMessage?: string;
	failedMessage?: string;
};

/**
 * `unread`: nothing was read, so nothing can be claimed — no counters, no
 * "all clear". `partial`: the verdict holds for the kinds that were read only.
 * `complete`: every swept kind was read.
 */
export type Reading = 'unread' | 'partial' | 'complete';

export function coverageOf(outcomes: ProbeOutcome[]): Coverage {
	const coverage: Coverage = {
		total: outcomes.length,
		read: 0,
		refused: [],
		failed: [],
		truncated: []
	};
	for (const outcome of outcomes) {
		if (outcome.status === 'read') {
			coverage.read++;
		} else if (outcome.status === 'truncated') {
			coverage.read++;
			coverage.truncated.push(
				`${outcome.read} of ${outcome.read + outcome.left} ${outcome.resource}`
			);
		} else if (outcome.status === 'refused') {
			coverage.refused.push(outcome.resource);
			coverage.refusedMessage ??= outcome.message;
		} else {
			coverage.failed.push(outcome.resource);
			coverage.failedMessage ??= outcome.message;
		}
	}
	return coverage;
}

export function readingOf(coverage: Coverage): Reading {
	// No probe at all is not a clean cluster: discovery found none of the swept
	// kinds, which only happens when it could not read the cluster either.
	if (coverage.read === 0) return 'unread';
	if (coverage.refused.length || coverage.failed.length || coverage.truncated.length) {
		return 'partial';
	}
	return 'complete';
}

/** Error codes that mean "this identity may not", as opposed to "it broke". */
export function isRefusal(code: number | undefined): boolean {
	return code === 401 || code === 403;
}
