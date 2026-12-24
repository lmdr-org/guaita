/**
 * How the server dials the apiserver.
 *
 * Plain TypeScript with type-only imports, so that `node --test` runs it as is.
 */

import type { Agent } from 'undici';

export type ApiserverTls = {
	ca?: string | Buffer;
	cert?: string | Buffer;
	key?: string | Buffer;
	rejectUnauthorized?: boolean;
};

export function apiserverAgentOptions(tls: ApiserverTls): Agent.Options {
	return {
		connect: {
			ca: tls.ca,
			cert: tls.cert,
			key: tls.key,
			rejectUnauthorized: tls.rejectUnauthorized
		},
		// HTTP/1.1, never HTTP/2. undici 8 negotiates h2 with any TLS server
		// that offers it, the apiserver does, and over h2 undici joins the
		// values of a repeated header into one: `Impersonate-Group: a, b`. The
		// apiserver then evaluates a single group literally named "a, b", which
		// no binding names. A user with one group never notices; with three,
		// every call is refused, which is how it was found. Over HTTP/1.1 each group travels as its own header.
		allowH2: false,
		// A watch or a `log -f` stays open for hours: without these two lines
		// undici cuts the response after five minutes of silence, which shows
		// up as a log stream that "stops on its own".
		bodyTimeout: 0,
		headersTimeout: 60_000,
		keepAliveTimeout: 60_000
	};
}
