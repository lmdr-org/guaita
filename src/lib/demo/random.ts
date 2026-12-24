/**
 * Names, identifiers and dates: randomness that comes out the same every time.
 *
 * A demo whose pod names and memory curves change on every load cannot be
 * tested, screenshotted or described in a README. Everything that looks random
 * in the demo is a hash of what it belongs to.
 */

export function hash(text: string): number {
	// FNV-1a, then a final mix: without it, neighbouring inputs (`pod-1`,
	// `pod-2`) give neighbouring outputs and the curves move in lockstep.
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	h ^= h >>> 16;
	h = Math.imul(h, 0x45d9f3b);
	return (h ^ (h >>> 16)) >>> 0;
}

/** A number in [0, 1) that belongs to this text. */
export const fraction = (text: string): number => hash(text) / 2 ** 32;

/** The alphabet Kubernetes uses for generated names: no vowels, no words. */
const SAFE = 'bcdfghjklmnpqrstvwxz2456789';

export function suffix(seed: string, length: number): string {
	let out = '';
	for (let i = 0; i < length; i++) out += SAFE[hash(`${seed}#${i}`) % SAFE.length];
	return out;
}

export function uid(seed: string): string {
	const hex = [0, 1, 2, 3].map((i) => hash(`${seed}/${i}`).toString(16).padStart(8, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** A date as the apiserver writes it: to the second. */
export const stamp = (at: number): string => new Date(at).toISOString().replace(/\.\d+Z$/, 'Z');
