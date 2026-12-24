import type { KubeTransport } from '$lib/kube/transport';
import { FAULTS, type Fault } from './faults';
import type { DemoTransport } from './transport';

/**
 * How far the visitor got, read from the cluster itself every second: a fault
 * counts as repaired when it is, whichever way it was done.
 */
export class DemoProgress {
	repaired = $state<string[]>([]);
	/** False on the clusters that have nothing to find. */
	playing = $state(false);
	readonly faults: Fault[] = FAULTS;

	#transport: DemoTransport;

	constructor(transport: KubeTransport) {
		this.#transport = transport as DemoTransport;
	}

	/** Call from an `$effect`; returns what stops it. */
	follow(): () => void {
		this.#read();
		const timer = setInterval(() => this.#read(), 1000);
		return () => clearInterval(timer);
	}

	#read(): void {
		const cluster = this.#transport.cluster();
		this.playing = !!cluster?.store.get('/namespaces', undefined, 'booking');
		const now = this.playing ? FAULTS.filter((f) => f.repaired(cluster!)).map((f) => f.id) : [];
		if (now.join() !== this.repaired.join()) this.repaired = now;
	}
}
