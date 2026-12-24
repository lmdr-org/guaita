import { randomInt } from 'node:crypto';
import type { Identity } from './identity';

/**
 * Pairing a phone, without putting a cluster credential on a screen.
 *
 * The screen shows a short one-time code, never the credential. The handset
 * exchanges it for a kubeconfig over TLS, and the code dies on first use. A
 * kubeconfig rendered as a QR would be a credential anyone can photograph.
 *
 * The pending codes live in memory. That is a deliberate limit, not an
 * oversight: they are valid for ninety seconds, so surviving a restart buys
 * nothing, and a second replica would simply issue its own.
 */

/** Crockford-style alphabet: no O/0, no I/1/L to misread off a screen. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const GROUPS = 3;
const GROUP_SIZE = 3;

/** Long enough to be unguessable in ninety seconds, short enough to type. */
const TTL_MS = 90_000;

/** A code that is being guessed is a code that should stop existing. */
const MAX_ATTEMPTS = 5;

type Pending = {
	identity: Identity;
	expiresAt: number;
	attempts: number;
};

const pending = new Map<string, Pending>();

function sweep(now: number): void {
	for (const [code, entry] of pending) {
		if (entry.expiresAt <= now) pending.delete(code);
	}
}

export function newCode(): string {
	const groups: string[] = [];
	for (let g = 0; g < GROUPS; g++) {
		let out = '';
		// `randomInt` and not `Math.random`: this is a credential for 90 seconds.
		for (let i = 0; i < GROUP_SIZE; i++) out += ALPHABET[randomInt(ALPHABET.length)];
		groups.push(out);
	}
	return groups.join('-');
}

export type Pairing = { code: string; expiresAt: number };

/** Opens a pairing window for an authenticated user. */
export function startPairing(identity: Identity): Pairing {
	const now = Date.now();
	sweep(now);

	// One pending code per user: asking for a new one invalidates the old, so a
	// code left on a forgotten screen cannot be used later.
	for (const [code, entry] of pending) {
		if (entry.identity.username === identity.username) pending.delete(code);
	}

	const code = newCode();
	const expiresAt = now + TTL_MS;
	pending.set(code, { identity, expiresAt, attempts: 0 });
	return { code, expiresAt };
}

export type ClaimResult =
	{ ok: true; identity: Identity } | { ok: false; reason: 'unknown' | 'expired' };

/**
 * Redeems a code, once. Both failure modes report the same thing to the caller
 * on purpose — telling an attacker that a code exists but has expired is a
 * hint they did not have to earn.
 */
export function claim(rawCode: string): ClaimResult {
	const now = Date.now();
	sweep(now);

	const code = rawCode.trim().toUpperCase();
	const entry = pending.get(code);
	if (!entry) {
		// Charge the attempt against every live code: without this, guessing is
		// free as long as each guess misses.
		for (const [key, other] of pending) {
			if (++other.attempts >= MAX_ATTEMPTS) pending.delete(key);
		}
		return { ok: false, reason: 'unknown' };
	}

	pending.delete(code);
	if (entry.expiresAt <= now) return { ok: false, reason: 'expired' };

	return { ok: true, identity: entry.identity };
}

/** Test seam: pending state is process-local and otherwise unreachable. */
export function resetPairing(): void {
	pending.clear();
}
