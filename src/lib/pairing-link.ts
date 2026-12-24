/**
 * What the QR code of a pairing says: where the web application is, and the
 * one-time code. Never a credential: a photograph of the screen is worth what
 * the nine characters under it are worth, for ninety seconds and once.
 */
export interface PairingLink {
	/** Host, with its port when it has one. */
	host: string;
	code: string;
}

/** Before it was called Guaita, the web application wrote `kubeye://pair`. */
const SCHEMES = new Set(['guaita:', 'kubeye:']);

/** Same alphabet as `server/pairing.ts`, dashes aside. */
const CODE = /^[A-Z0-9]{3}-?[A-Z0-9]{3}-?[A-Z0-9]{3}$/;

export function pairingLink({ host, code }: PairingLink): string {
	return `guaita://pair?${new URLSearchParams({ h: host, c: code })}`;
}

/**
 * Reads a scanned text, or `undefined` when it is not a pairing.
 *
 * The host ends up in an address the phone calls, so it has to be a host and
 * nothing more: no path, no account, no scheme of its own.
 */
export function readPairingLink(text: string): PairingLink | undefined {
	let link: URL;
	try {
		link = new URL(text.trim());
	} catch {
		return undefined;
	}
	// `guaita://pair` parses as a host or as a path, depending on the engine.
	const target = (link.host + link.pathname).replace(/^\/+|\/+$/g, '');
	if (!SCHEMES.has(link.protocol) || target !== 'pair') return undefined;

	const host = link.searchParams.get('h')?.trim().toLowerCase() ?? '';
	const code = link.searchParams.get('c')?.trim().toUpperCase() ?? '';
	if (!CODE.test(code) || !isHost(host)) return undefined;
	return { host, code };
}

function isHost(host: string): boolean {
	if (!host || /[\s/\\?#@]/.test(host)) return false;
	try {
		// The default port is dropped by the parser, hence the second form.
		const parsed = new URL(`https://${host}`);
		return parsed.host === host || `${parsed.host}:443` === host;
	} catch {
		return false;
	}
}
