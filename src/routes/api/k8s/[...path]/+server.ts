import type { RequestHandler } from './$types';
import { identityFrom } from '$lib/server/identity';
import {
	assertKnownContext,
	assertSafePath,
	compressed,
	contextAskedBy,
	Unreachable,
	upstream
} from '$lib/server/upstream';

/**
 * REST proxy to the apiserver.
 *
 * Deliberately dumb: it interprets neither the request nor the response, it
 * adds the credential and applies the path allowlist. All knowledge of the
 * Kubernetes model lives client-side, in `src/lib/kube/`, shared with the
 * native application.
 */
const forward: RequestHandler = async ({ params, request, url }) => {
	const path = assertSafePath(params.path ?? '');
	const identity = identityFrom(request);
	// A header and not a query parameter: `url.search` below is relayed to the
	// apiserver untouched, so a parameter of ours would travel upstream.
	const context = assertKnownContext(contextAskedBy(request.headers));

	const gzip = /\bgzip\b/.test(request.headers.get('accept-encoding') ?? '');
	// A change feed is held open for a second and read by the client in one go:
	// compressing it is fine, waiting on it is the point.
	const res = await upstream(path, identity, {
		method: request.method,
		context,
		search: url.search,
		accept: request.headers.get('accept'),
		gzip,
		signal: request.signal,
		contentType: request.headers.get('content-type'),
		body:
			request.method === 'GET' || request.method === 'HEAD'
				? null
				: (request.body as ReadableStream<Uint8Array> | null)
	}).catch((e: unknown) => {
		if (e instanceof Unreachable) return e.response;
		// Nobody is left to read the answer: the view was closed.
		if (request.signal.aborted) return new Response(null, { status: 499 });
		throw e;
	});
	if (res instanceof Response) return res;

	// The body is relayed as a stream: a list of 3,000 pods must not be
	// buffered server-side before it reaches the phone.
	return compressed(res, gzip);
};

export const GET = forward;
export const POST = forward;
export const PUT = forward;
export const PATCH = forward;
export const DELETE = forward;
