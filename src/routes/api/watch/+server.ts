import type { RequestHandler } from './$types';
import { identityFrom } from '$lib/server/identity';
import { assertKnownContext, CONTEXT_PARAM, assertSafePath, upstream } from '$lib/server/upstream';
import { TABLE_ACCEPT } from '$lib/kube/path';
import { lines, sseFrame, sseResponse, watchError } from '$lib/server/stream';

/**
 * Apiserver watch, relayed as Server-Sent Events.
 *
 * The client passes the collection path in `path` and its watch options in the
 * other parameters. We force `watch=true` and `allowWatchBookmarks=true`:
 * bookmarks are what allows resuming a watch after the app was backgrounded
 * without relisting the whole collection.
 */
export const GET: RequestHandler = async ({ url, request }) => {
	const path = assertSafePath(url.searchParams.get('path') ?? '');
	const identity = identityFrom(request);
	// Validated here, before the stream opens: once `sseResponse` has sent its
	// status line there is no way left to answer 400.
	const context = assertKnownContext(url.searchParams.get(CONTEXT_PARAM));

	const search = new URLSearchParams();
	for (const key of ['labelSelector', 'fieldSelector', 'resourceVersion', 'timeoutSeconds']) {
		const value = url.searchParams.get(key);
		if (value) search.set(key, value);
	}
	search.set('watch', 'true');
	search.set('allowWatchBookmarks', 'true');

	// `table` mode has the apiserver compute the columns, exactly like
	// `kubectl get -w`: CRDs are rendered without a line of code on our side,
	// `additionalPrinterColumns` included.
	const accept = url.searchParams.get('format') === 'object' ? 'application/json' : TABLE_ACCEPT;

	return sseResponse(async (push, signal) => {
		const res = await upstream(path, identity, {
			context,
			search: `?${search}`,
			accept,
			signal
		});

		if (!res.ok || !res.body) {
			const body = await res.text().catch(() => '');
			push(sseFrame(watchError(res.status, body)));
			return;
		}

		// The apiserver emits newline-delimited JSON; each line is already
		// exactly one WatchEvent.
		for await (const line of lines(res.body, signal)) push(sseFrame(line));
	});
};
