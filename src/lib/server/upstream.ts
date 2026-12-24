import { Readable } from 'node:stream';
import { error } from '@sveltejs/kit';
import { request as undiciRequest } from 'undici';
import { clusterAccess, UnknownContext } from './cluster';
import { impersonationHeaders, type Identity } from './identity';
import { reportRefusal } from './refusals';

/**
 * The proxy must only serve the resource API.
 *
 * Without this allowlist, `/api/k8s/<anything>` becomes generic apiserver
 * access carrying the app's credential: `/debug/pprof`, `/metrics`, `/logs`,
 * `/openapi/v3` all become reachable from the browser. So we only allow the
 * two prefixes that carry resources, and reject any path traversal segment.
 */
const SAFE_PATH = /^(api|apis)(\/[A-Za-z0-9][A-Za-z0-9._:-]*)*$/;

export function assertSafePath(path: string): string {
	const clean = path.replace(/^\/+/, '');
	if (!SAFE_PATH.test(clean) || clean.split('/').includes('..')) {
		error(400, `API path refused: ${path}`);
	}
	return clean;
}

/**
 * Where a request says which cluster it wants.
 *
 * Two mechanisms rather than one, and not out of taste. The REST proxy relays
 * `url.search` to the apiserver verbatim, so a query parameter there would
 * travel upstream as a field it does not know — hence a header. EventSource
 * and the browser's WebSocket constructor cannot set headers at all, so the
 * streaming endpoints have no choice but a parameter. Each endpoint reads the
 * one available to it.
 */
const CONTEXT_HEADER = 'x-guaita-context';
export const CONTEXT_PARAM = 'context';

/**
 * The header's name before the application was renamed, still honoured.
 *
 * A tab left open across that deployment keeps sending it. Ignored, its
 * requests would fall back to the default context: a delete meant for one
 * cluster would land on another.
 */
const FORMER_CONTEXT_HEADER = 'x-kubeye-context';

export function contextAskedBy(headers: Headers): string | null {
	return headers.get(CONTEXT_HEADER) ?? headers.get(FORMER_CONTEXT_HEADER);
}

/**
 * Validates a context name coming from the client, before anything is opened.
 *
 * Called at the top of a route rather than left to `upstream`: the streaming
 * endpoints call `upstream` from inside an already-started SSE response, where
 * the status line has been sent and a 400 can no longer be expressed. Failing
 * here turns a typo — or a probe — into a clean rejection instead of a stream
 * that opens and immediately dies.
 */
export function assertKnownContext(name: string | null | undefined): string | undefined {
	if (!name) return undefined;
	try {
		clusterAccess(name);
	} catch (e) {
		if (e instanceof UnknownContext) error(400, e.message);
		throw e;
	}
	return name;
}

/**
 * Headers the apiserver returns that must not be relayed as-is.
 *
 * `content-encoding` is not one of them: undici hands the body over as it came,
 * so a compressed one has to say that it is.
 */
const HOP_BY_HOP = new Set([
	'connection',
	'keep-alive',
	'transfer-encoding',
	'upgrade',
	'content-length'
]);

export function passthroughHeaders(from: Headers): Headers {
	const out = new Headers();
	for (const [k, v] of from) if (!HOP_BY_HOP.has(k.toLowerCase())) out.set(k, v);
	return out;
}

/**
 * The apiserver did not answer: down, moved, or not trusted.
 *
 * Told apart from an answer that says no, and told in full. The person reading
 * is trying to find out what is broken, and "Internal Error" says that Guaita is.
 */
export class Unreachable extends Error {
	constructor(server: string, cause: unknown) {
		const { code, message } = (cause ?? {}) as { code?: string; message?: string };
		super(`The apiserver did not answer at ${new URL(server).host}: ${message || code || cause}`, {
			cause
		});
		this.name = 'Unreachable';
	}

	/** In the shape of any other refusal: the client reads one kind of error. */
	get response(): Response {
		return Response.json(
			{
				kind: 'Status',
				apiVersion: 'v1',
				status: 'Failure',
				reason: 'Unreachable',
				message: this.message,
				code: 502
			},
			{ status: 502 }
		);
	}
}

/** Bytes under which compressing costs more than it saves. */
const WORTH_COMPRESSING = 1024;

/**
 * Compresses what the apiserver left as it was.
 *
 * It only does it itself above 128 KiB, and never for what it relays from a
 * kubelet. Fourteen lists of a hundred kilobytes are still the bulk of what a
 * phone downloads.
 */
export function compressed(res: UpstreamResponse, accepts: boolean): Response {
	const headers = passthroughHeaders(res.headers);
	const size = Number(res.headers.get('content-length') ?? Infinity);
	const json = /json/.test(res.headers.get('content-type') ?? '');
	let body = res.body;
	if (accepts && json && body && size > WORTH_COMPRESSING && !headers.has('content-encoding')) {
		// Same double declaration of the web stream types as in `upstream`.
		const gzip = new CompressionStream('gzip') as unknown as ReadableWritablePair<
			Uint8Array,
			Uint8Array
		>;
		body = body.pipeThrough(gzip);
		headers.set('content-encoding', 'gzip');
	}
	headers.append('vary', 'accept-encoding');
	return new Response(body, { status: res.status, statusText: res.statusText, headers });
}

export type UpstreamInit = {
	method?: string;
	search?: string;
	/**
	 * Which context to dial. Absent means the server's default.
	 *
	 * It arrives from the client, so it is never trusted: `clusterAccess`
	 * refuses any name the kubeconfig does not declare — or that KUBE_CONTEXTS
	 * excludes — before a credential is built for it.
	 */
	context?: string;
	accept?: string | null;
	/**
	 * The client takes a compressed body. Only for a body that is relayed whole:
	 * the streaming routes read theirs line by line.
	 */
	gzip?: boolean;
	contentType?: string | null;
	body?: ReadableStream<Uint8Array> | string | null;
	signal?: AbortSignal;
};

/**
 * Normalised apiserver response.
 *
 * undici hands back a Node stream; the rest of the server works in web types.
 * The conversion happens here, once, rather than in every route.
 */
export type UpstreamResponse = {
	ok: boolean;
	status: number;
	statusText: string;
	headers: Headers;
	body: ReadableStream<Uint8Array> | null;
	text(): Promise<string>;
};

/**
 * Calls the apiserver. This is the only function in the repository that adds a
 * credential to an outgoing request.
 *
 * Deliberately `undici.request` and not `fetch`. Two reasons, either one
 * sufficient:
 *
 *  - `fetch` builds a `Headers` object, and the web specification *combines*
 *    same-name values into a single comma-separated string. The apiserver
 *    reads `Impersonate-Group` as a list of distinct headers: combined, two
 *    groups become one group named "a, b" and the user's RBAC no longer
 *    applies. No `fetch` API can emit a duplicate header.
 *  - Node's global `fetch` bundles its own copy of undici and rejects a
 *    dispatcher coming from the `undici` package, which would cost us the CA
 *    and the client certificate.
 */
export async function upstream(
	path: string,
	identity: Identity,
	init: UpstreamInit = {}
): Promise<UpstreamResponse> {
	const { server, dispatcher, baseHeaders } = clusterAccess(init.context);

	// `Record<string, string | string[]>`: an array value really does become
	// several headers on the wire, which is the whole point here.
	const headers: Record<string, string | string[]> = {
		...baseHeaders,
		accept: init.accept || 'application/json',
		'user-agent': 'guaita'
	};
	if (init.contentType) headers['content-type'] = init.contentType;
	if (init.gzip) headers['accept-encoding'] = 'gzip';

	const impersonation = impersonationHeaders(identity);
	const user = impersonation.find(([name]) => name === 'Impersonate-User');
	if (user) headers['impersonate-user'] = user[1];
	const groups = impersonation.filter(([name]) => name === 'Impersonate-Group');
	if (groups.length) headers['impersonate-group'] = groups.map(([, value]) => value);

	const response = await undiciRequest(`${server}/${path}${init.search ?? ''}`, {
		method: (init.method ?? 'GET') as 'GET',
		headers,
		// Node declares web stream types twice (DOM and node:stream/web):
		// structurally identical, nominally incompatible.
		body:
			init.body instanceof ReadableStream
				? Readable.fromWeb(init.body as Parameters<typeof Readable.fromWeb>[0])
				: init.body,
		signal: init.signal,
		dispatcher
	}).catch((e: unknown) => {
		if (init.signal?.aborted) throw e;
		throw new Unreachable(server, e);
	});

	reportRefusal(response.statusCode, init.method ?? 'GET', path, impersonation);

	const responseHeaders = new Headers();
	for (const [name, value] of Object.entries(response.headers)) {
		if (value === undefined) continue;
		for (const single of Array.isArray(value) ? value : [value]) {
			responseHeaders.append(name, single);
		}
	}

	return {
		ok: response.statusCode < 400,
		status: response.statusCode,
		statusText: '',
		headers: responseHeaders,
		body: Readable.toWeb(response.body) as ReadableStream<Uint8Array>,
		text: () => response.body.text()
	};
}
