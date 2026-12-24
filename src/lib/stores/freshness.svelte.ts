/**
 * How current the screen is, named.
 *
 * Each live view reports the phase of whatever it is showing; the status line
 * prints it on every screen. Three words and no more, because they call for
 * three different reactions: `live` you trust, `stale` you refresh, `lost` you
 * stop acting on.
 */
export type Phase = 'live' | 'stale' | 'lost';

class Freshness {
	/** Undefined when the current view has no stream of its own. */
	phase = $state<Phase | undefined>(undefined);

	/**
	 * Reports a phase for as long as the calling effect lives. Returns the
	 * cleanup, so a view that goes away takes its claim with it.
	 */
	report(phase: Phase | undefined): () => void {
		this.phase = phase;
		return () => {
			if (this.phase === phase) this.phase = undefined;
		};
	}
}

export const freshness = new Freshness();
