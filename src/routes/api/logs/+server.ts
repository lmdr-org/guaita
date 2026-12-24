import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { identityFrom } from '$lib/server/identity';
import { assertKnownContext, CONTEXT_PARAM, upstream } from '$lib/server/upstream';
import { lines, sseFrame, sseResponse, statusMessage } from '$lib/server/stream';

const NAME = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;

/**
 * Container logs, relayed as SSE.
 *
 * The defaults are deliberately low: on a mobile data plan, the full history
 * of a chatty pod runs to tens of megabytes and adds nothing to a diagnosis
 * that always starts with "what just happened".
 */
export const GET: RequestHandler = async ({ url, request }) => {
	const namespace = url.searchParams.get('namespace') ?? '';
	const pod = url.searchParams.get('pod') ?? '';
	if (!NAME.test(namespace) || !NAME.test(pod)) error(400, 'Invalid namespace or pod');

	const identity = identityFrom(request);
	const context = assertKnownContext(url.searchParams.get(CONTEXT_PARAM));
	const search = new URLSearchParams({
		follow: url.searchParams.get('follow') ?? 'true',
		tailLines: url.searchParams.get('tailLines') ?? '500',
		timestamps: url.searchParams.get('timestamps') ?? 'false'
	});
	const container = url.searchParams.get('container');
	if (container) search.set('container', container);
	const since = url.searchParams.get('sinceSeconds');
	if (since) search.set('sinceSeconds', since);
	if (url.searchParams.get('previous') === 'true') search.set('previous', 'true');

	return sseResponse(async (push, signal) => {
		const res = await upstream(`api/v1/namespaces/${namespace}/pods/${pod}/log`, identity, {
			context,
			search: `?${search}`,
			// Not `text/plain`, even though that is what comes back: the apiserver
			// content-negotiates the subresource against its own list and answers
			// 406 NotAcceptable. kubectl sends `*/*` here for the same reason.
			accept: '*/*',
			signal
		});

		if (!res.ok || !res.body) {
			const body = await res.text().catch(() => '');
			push(sseFrame(statusMessage(res.status, body), 'kube-error'));
			return;
		}

		for await (const line of lines(res.body, signal)) push(sseFrame(line));
		push(sseFrame('', 'eof'));
	});
};
