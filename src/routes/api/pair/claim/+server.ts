import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { env } from '$env/dynamic/private';
import { PairingRefused } from '$lib/server/handset';
import { claim } from '$lib/server/pairing';
import { mobileKubeconfig } from '$lib/server/mobileconfig';

/**
 * Where the native application's page lives: a custom scheme on Linux, macOS and
 * iOS, a reserved host on Android and Windows. The claim is the one call it
 * makes to this server, from another origin by construction, and a webview obeys
 * CORS like any browser: without these headers it never sees the answer.
 *
 * Those origins and no other. No website can claim one, so a page someone visits
 * cannot read a kubeconfig here.
 */
const APP_ORIGINS = new Set([
	'tauri://localhost',
	'http://tauri.localhost',
	'https://tauri.localhost'
]);

function corsFor(request: Request): Record<string, string> {
	const origin = request.headers.get('origin');
	return origin && APP_ORIGINS.has(origin)
		? {
				'access-control-allow-origin': origin,
				'access-control-allow-methods': 'POST',
				'access-control-allow-headers': 'content-type',
				vary: 'origin'
			}
		: { vary: 'origin' };
}

export const OPTIONS: RequestHandler = ({ request }) =>
	new Response(null, { status: 204, headers: corsFor(request) });

/**
 * Redeems a pairing code for a kubeconfig.
 *
 * Unauthenticated on purpose: the handset has no session yet — the code *is*
 * the credential, which is why it lives ninety seconds, works once, and dies
 * after a handful of wrong guesses. The sign-in proxy in front of the
 * application has to let this one path through, and nothing else.
 */
export const POST: RequestHandler = async ({ request }) => {
	// Refusals travel as JSON with the CORS headers, and not through `error()`,
	// which would drop them: the phone would show "failed to fetch" in place of
	// the reason.
	const headers = corsFor(request);
	const refuse = (status: number, message: string) => json({ message }, { status, headers });

	if (env.PAIRING_ENABLED !== 'true') return refuse(403, 'Pairing is disabled');

	const body = (await request.json().catch(() => ({}))) as { code?: string };
	if (typeof body.code !== 'string' || body.code.length > 32) return refuse(400, 'Malformed code');

	const result = claim(body.code);
	// One message for both failure modes: distinguishing "never existed" from
	// "expired" hands an attacker a hint they did not earn.
	if (!result.ok) return refuse(400, 'Unknown or expired code');

	try {
		return json(await mobileKubeconfig(result.identity), { headers });
	} catch (e) {
		return refuse(
			e instanceof PairingRefused ? 409 : 502,
			e instanceof Error ? e.message : 'Cannot issue a credential'
		);
	}
};
