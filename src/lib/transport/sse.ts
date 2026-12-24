/**
 * Bounded async queue: the bridge between a callback API (EventSource, Tauri
 * Channel) and a `for await`.
 *
 * Bounded, because that is the difference between a chatty log stream that
 * bogs the phone down and one that drops what nobody will read. We drop from
 * the head: recent lines are the interesting ones.
 */
export class AsyncQueue<T> implements AsyncIterable<T> {
	#items: T[] = [];
	#waiting: ((r: IteratorResult<T>) => void)[] = [];
	#done = false;
	#error: unknown;

	constructor(private readonly capacity = 5000) {}

	push(item: T): void {
		if (this.#done) return;
		const waiter = this.#waiting.shift();
		if (waiter) {
			waiter({ value: item, done: false });
			return;
		}
		this.#items.push(item);
		if (this.#items.length > this.capacity) this.#items.shift();
	}

	close(error?: unknown): void {
		if (this.#done) return;
		this.#done = true;
		this.#error = error;
		for (const w of this.#waiting.splice(0)) w({ value: undefined as never, done: true });
	}

	async *[Symbol.asyncIterator](): AsyncGenerator<T> {
		for (;;) {
			if (this.#items.length) {
				yield this.#items.shift()!;
				continue;
			}
			if (this.#done) {
				if (this.#error) throw this.#error;
				return;
			}
			const next = await new Promise<IteratorResult<T>>((r) => this.#waiting.push(r));
			if (next.done) {
				if (this.#error) throw this.#error;
				return;
			}
			yield next.value;
		}
	}
}

export type SseMessage = { event: string; data: string };

/**
 * Consumes an EventSource as an iterable.
 *
 * We disable EventSource's automatic reconnection: resuming a watch requires
 * sending back the last `resourceVersion`, which the browser knows nothing
 * about. The resume logic lives in `resilient-watch`.
 */
export function sseIterator(
	url: string,
	signal: AbortSignal,
	events: string[] = []
): AsyncIterable<SseMessage> {
	const queue = new AsyncQueue<SseMessage>();
	const source = new EventSource(url);

	const stop = () => {
		source.close();
		queue.close();
	};

	source.onmessage = (e) => queue.push({ event: 'message', data: e.data });
	for (const name of events) {
		source.addEventListener(name, (e) =>
			queue.push({ event: name, data: (e as MessageEvent).data })
		);
	}
	source.onerror = () => {
		// EventSource cannot tell "the server closed cleanly" from "the
		// connection dropped": either way we hand control back to the caller,
		// who does know whether to resume.
		source.close();
		queue.close();
	};

	signal.addEventListener('abort', stop, { once: true });
	return queue;
}
