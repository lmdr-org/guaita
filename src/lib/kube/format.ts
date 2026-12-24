/** Age in kubectl format: `12d`, `5h32m`, `3m14s`, `7s`. */
export function age(from: string | Date | number | undefined, now = Date.now()): string {
	if (!from) return '';
	const t =
		typeof from === 'number' ? from : typeof from === 'string' ? Date.parse(from) : from.getTime();
	if (Number.isNaN(t)) return '';

	let s = Math.max(0, Math.floor((now - t) / 1000));
	if (s < 60) return `${s}s`;

	const d = Math.floor(s / 86400);
	s -= d * 86400;
	const h = Math.floor(s / 3600);
	s -= h * 3600;
	const m = Math.floor(s / 60);
	s -= m * 60;

	// kubectl drops the fine detail as soon as the age passes a few days:
	// "12d" reads at a glance, "12d4h37m9s" does not.
	if (d > 7) return `${d}d`;
	if (d > 0) return h > 0 ? `${d}d${h}h` : `${d}d`;
	if (h > 0) return m > 0 ? `${h}h${m}m` : `${h}h`;
	return s > 0 ? `${m}m${s}s` : `${m}m`;
}

/** Human-readable bytes, base 1024 like Kubernetes limits. */
/**
 * CPU the way a terminal shows it: millicores, integer.
 *
 * `0.52` says nothing at a glance; `520m` is the same unit the requests and
 * limits are written in, so the number and its budget can be compared without
 * converting anything in your head.
 */
export function millicores(n: number): string {
	if (!n) return '0';
	if (n < 1) return `${Math.round(n * 1000)}m`;
	// `1` and not `1.00`: a limit of one core is written `1` in the manifest,
	// and the panel should read like the thing it describes.
	return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, '');
}

export function bytes(n: number): string {
	const units = ['B', 'Ki', 'Mi', 'Gi', 'Ti'];
	let i = 0;
	while (n >= 1024 && i < units.length - 1) {
		n /= 1024;
		i++;
	}
	return `${n < 10 && i > 0 ? n.toFixed(1) : Math.round(n)}${units[i]}`;
}

/**
 * Kubernetes quantity -> number. Handles binary suffixes (`128Mi`), decimal
 * ones (`1G`), exponent form (`1e3`) and the sub-unit suffixes.
 *
 * `n` matters more than it looks: metrics.k8s.io reports node CPU in
 * *nanocores* (`238932025n`). Treating an unknown suffix as 1 turns 0.24 cores
 * into 238 million and the meter reads several billion percent.
 */
export function quantity(value: string | number | undefined): number {
	if (value === undefined) return 0;
	if (typeof value === 'number') return value;

	const m = /^(-?[0-9.]+(?:[eE][-+]?[0-9]+)?)([a-zA-Zµ]*)$/.exec(value.trim());
	if (!m) return 0;
	const n = Number.parseFloat(m[1]);
	if (Number.isNaN(n)) return 0;
	const suffixes: Record<string, number> = {
		'': 1,
		n: 1e-9,
		u: 1e-6,
		'\u00b5': 1e-6,
		m: 1e-3,
		k: 1e3,
		M: 1e6,
		G: 1e9,
		T: 1e12,
		P: 1e15,
		E: 1e18,
		Ki: 1024,
		Mi: 1024 ** 2,
		Gi: 1024 ** 3,
		Ti: 1024 ** 4,
		Pi: 1024 ** 5,
		Ei: 1024 ** 6
	};
	const factor = suffixes[m[2]];
	// An unknown suffix is a parsing failure, not "times one": silently scaling
	// by 1 is exactly how nanocores became billions of percent.
	return factor === undefined ? 0 : n * factor;
}
