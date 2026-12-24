import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { env } from '$env/dynamic/private';
import { identityFrom } from '$lib/server/identity';
import { PairingRefused } from '$lib/server/handset';
import { previewHandset } from '$lib/server/mobileconfig';
import { startPairing } from '$lib/server/pairing';

/**
 * Opens a pairing window for the signed-in user.
 *
 * Authenticated by the same forwarded headers as everything else: the code this
 * returns is what lets a handset act as this person, so it must not be
 * obtainable by anyone who can merely reach the endpoint.
 *
 * The cluster is asked first what this phone would be allowed to be. A code that
 * leads to a refused credential is worse than no code: the refusal would only
 * show on the phone, as a 403 with no cause.
 */
export const POST: RequestHandler = async ({ request }) => {
	if (env.PAIRING_ENABLED !== 'true') error(403, 'Pairing is disabled');

	const identity = identityFrom(request);
	if (!identity.authenticated) error(401, 'Sign in before pairing a device');

	try {
		const handset = await previewHandset(identity);
		return json({ ...startPairing(identity), handset });
	} catch (e) {
		const message = e instanceof Error ? e.message : 'The cluster did not answer';
		error(e instanceof PairingRefused ? 409 : 502, message);
	}
};
