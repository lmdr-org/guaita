import { WebSocketServer, WebSocket } from 'ws';
import { clusterCredentials, UnknownContext } from './kubeconfig.js';
import { identityFromHeaders, impersonationFor, unidentified } from './identity.js';

/**
 * `kubectl exec`, relayed.
 *
 * `adapter-node` serves HTTP only — it never sees an `upgrade` event — so the
 * terminal cannot be a `+server.ts` route. It lives here instead, behind the
 * same wrapper in production and in `pnpm dev`.
 *
 * The relay is deliberately dumb: frames pass through byte for byte in both
 * directions. The apiserver's channel protocol prefixes every frame with one
 * byte (0 stdin, 1 stdout, 2 stderr, 3 status, 4 resize), and decoding then
 * re-encoding it here would buy nothing while risking a split multi-byte UTF-8
 * sequence — a mangled character in a log is cosmetic, in a shell it is a
 * command you did not type.
 *
 * What is *not* delegated is authorisation. The credential this process holds
 * is privileged; the impersonation headers are what put the user's own RBAC
 * back in front of it, and they are applied here, from the same rules the HTTP
 * proxy uses. Without impersonation the terminal would run as the app's own
 * account, which is why it stays off by default.
 */

const SUBPROTOCOL = 'v5.channel.k8s.io';

/** Rejects anything that is not a plain Kubernetes name. */
const SAFE_NAME = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/i;

/** A command is a handful of short arguments, never an essay. */
const MAX_ARGS = 16;
const MAX_ARG_LENGTH = 256;

/**
 * @param {import('node:net').Socket} socket
 * @param {number} code
 * @param {string} reason
 */
function refuse(socket, code, reason) {
	socket.write(`HTTP/1.1 ${code} ${reason}\r\nConnection: close\r\n\r\n`);
	socket.destroy();
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {{ error?: string, namespace?: string, pod?: string, context?: string, search?: URLSearchParams }}
 */
function parse(req) {
	const url = new URL(req.url ?? '/', 'http://localhost');
	const namespace = url.searchParams.get('namespace') ?? '';
	const pod = url.searchParams.get('pod') ?? '';
	const container = url.searchParams.get('container') ?? '';
	const command = url.searchParams.getAll('command');
	// A query parameter and not a header: the browser's WebSocket constructor
	// takes neither headers nor a body. `clusterCredentials` is what validates
	// it — a name absent from the kubeconfig never becomes a credential.
	const context = url.searchParams.get('context') ?? undefined;

	if (!SAFE_NAME.test(namespace)) return { error: 'invalid namespace' };
	if (!SAFE_NAME.test(pod)) return { error: 'invalid pod' };
	if (container && !SAFE_NAME.test(container)) return { error: 'invalid container' };
	if (command.length === 0) return { error: 'no command' };
	if (command.length > MAX_ARGS) return { error: 'too many arguments' };
	if (command.some((c) => c.length > MAX_ARG_LENGTH)) return { error: 'argument too long' };

	const search = new URLSearchParams({
		stdin: 'true',
		stdout: 'true',
		stderr: 'true',
		tty: 'true'
	});
	if (container) search.set('container', container);
	for (const c of command) search.append('command', c);

	return { namespace, pod, context, search };
}

/**
 * Installs the `/api/exec` upgrade handler on an HTTP server.
 *
 * Typed structurally rather than as `http.Server`: Vite may hand us an HTTP/2
 * server, and all this needs is somewhere to listen for `upgrade`.
 *
 * @param {{ on: (event: 'upgrade', listener: (req: any, socket: any, head: any) => void) => unknown }} server
 * @param {Record<string, string | undefined>} [env]
 */
export function attachExec(server, env = process.env) {
	const wss = new WebSocketServer({ noServer: true });

	server.on('upgrade', (req, socket, head) => {
		const url = new URL(req.url ?? '/', 'http://localhost');
		if (url.pathname !== '/api/exec') return; // Vite's HMR socket, among others.

		if (env.TERMINAL_ENABLED !== 'true') return refuse(socket, 403, 'Terminal disabled');

		const { error, namespace, pod, context, search } = parse(req);
		if (error) return refuse(socket, 400, error);

		const identity = identityFromHeaders((name) => req.headers[name.toLowerCase()], env);
		if (unidentified(identity, env)) return refuse(socket, 401, 'Unauthenticated');

		let credentials;
		try {
			credentials = clusterCredentials(env, context);
		} catch (e) {
			// A context this server does not serve is the caller's mistake, not a
			// missing credential: saying 503 would send someone looking at the
			// deployment for a typo in a query string.
			if (e instanceof UnknownContext) return refuse(socket, 400, 'Unknown context');
			return refuse(socket, 503, 'No cluster credential');
		}

		const target =
			credentials.server.replace(/^http/, 'ws') +
			`/api/v1/namespaces/${namespace}/pods/${pod}/exec?${search}`;

		/** @type {Record<string, string | string[]>} */
		const headers = { ...credentials.headers };
		for (const [name, value] of impersonationFor(identity, env)) {
			const existing = headers[name];
			headers[name] = existing
				? Array.isArray(existing)
					? [...existing, value]
					: [existing, value]
				: value;
		}

		const upstream = new WebSocket(target, [SUBPROTOCOL], {
			ca: credentials.ca,
			cert: credentials.cert,
			key: credentials.key,
			rejectUnauthorized: credentials.rejectUnauthorized,
			headers
		});

		// The client socket is only completed once the apiserver has accepted:
		// otherwise the browser gets an open terminal that is already dead, and
		// the real reason — a 403 from RBAC — never reaches it.
		upstream.on('open', () => {
			wss.handleUpgrade(req, socket, head, (client) => {
				const closeBoth = () => {
					if (client.readyState === WebSocket.OPEN) client.close();
					if (upstream.readyState === WebSocket.OPEN) upstream.close();
				};

				client.on('message', (data, isBinary) => {
					if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
				});
				upstream.on('message', (data, isBinary) => {
					if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary });
				});

				client.on('close', closeBoth);
				upstream.on('close', closeBoth);
				client.on('error', closeBoth);
				upstream.on('error', closeBoth);
			});
		});

		upstream.on('unexpected-response', (_req, res) => {
			// 403 from RBAC, 404 for a pod that has moved: say which.
			refuse(socket, res.statusCode ?? 502, res.statusMessage ?? 'Upstream refused');
		});

		upstream.on('error', () => {
			if (!socket.destroyed) refuse(socket, 502, 'Cannot reach the apiserver');
		});
	});
}
