/**
 * Streaming helpers for the two SSE endpoints (watch and logs).
 *
 * SSE rather than WebSocket: mobile proxies and captive portals treat a long
 * HTTP response better than an upgrade, and `EventSource` reconnects on its
 * own. The price is this small amount of plumbing.
 */

const encoder = new TextEncoder();

/** One SSE frame. Internal newlines have to be re-prefixed. */
export function sseFrame(data: string, event?: string): Uint8Array {
	const lines = data.split('\n').map((l) => `data: ${l}`);
	return encoder.encode(`${event ? `event: ${event}\n` : ''}${lines.join('\n')}\n\n`);
}

/**
 * An error in the shape the apiserver gives its own: a Status under `object`.
 * The client reads one kind of ERROR event, wherever it comes from.
 */
export function watchError(code: number, body: string): string {
	const reason = statusMessage(code, body);
	return JSON.stringify({ type: 'ERROR', object: { code, reason } });
}

/** The sentence inside a Status, which is what a person can use of it. */
export function statusMessage(code: number, body: string): string {
	try {
		return (JSON.parse(body) as { message?: string }).message ?? body;
	} catch {
		// Not a Status: whatever answered said it in plain text, or not at all.
		return body || `HTTP ${code}`;
	}
}

/** SSE comment: ignored by the client, but keeps the connection alive. */
export const SSE_HEARTBEAT = encoder.encode(': keepalive\n\n');

export const SSE_HEADERS = {
	'Content-Type': 'text/event-stream; charset=utf-8',
	'Cache-Control': 'no-cache, no-transform',
	Connection: 'keep-alive',
	// Traefik and nginx buffer by default: without this, logs arrive in blocks
	// of several kilobytes, which makes following them useless.
	'X-Accel-Buffering': 'no'
};

/**
 * Splits a byte stream into complete lines.
 *
 * An HTTP chunk never aligns with line boundaries: without this buffer, a
 * watch JSON object split in two is parsed as two invalid fragments and the
 * watch looks intermittently "corrupted".
 */
export async function* lines(
	body: ReadableStream<Uint8Array>,
	signal?: AbortSignal
): AsyncGenerator<string> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = '';

	try {
		for (;;) {
			if (signal?.aborted) return;
			const { done, value } = await reader.read();
			if (done) break;

			buffer += decoder.decode(value, { stream: true });
			let nl: number;
			while ((nl = buffer.indexOf('\n')) !== -1) {
				const line = buffer.slice(0, nl);
				buffer = buffer.slice(nl + 1);
				if (line) yield line;
			}
		}
		if (buffer) yield buffer;
	} finally {
		await reader.cancel().catch(() => {});
	}
}

/**
 * Wraps a frame producer into an SSE response, with a heartbeat and clean
 * cancellation when the client hangs up.
 */
export function sseResponse(
	produce: (push: (chunk: Uint8Array) => void, signal: AbortSignal) => Promise<void>
): Response {
	const controllerAbort = new AbortController();

	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			let closed = false;
			const push = (chunk: Uint8Array) => {
				if (!closed) controller.enqueue(chunk);
			};

			const beat = setInterval(() => push(SSE_HEARTBEAT), 25_000);

			try {
				await produce(push, controllerAbort.signal);
			} catch (e) {
				if (!controllerAbort.signal.aborted) {
					push(sseFrame(watchError(0, e instanceof Error ? e.message : String(e))));
				}
			} finally {
				clearInterval(beat);
				closed = true;
				try {
					controller.close();
				} catch {
					// Already closed because the client hung up: nothing to do.
				}
			}
		},
		cancel() {
			controllerAbort.abort();
		}
	});

	return new Response(stream, { headers: SSE_HEADERS });
}
