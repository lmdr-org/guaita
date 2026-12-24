import { browser } from '$app/environment';

/**
 * Keys no on-screen keyboard produces.
 *
 * A soft keyboard sends letters, digits, Enter and Backspace. It has no
 * Escape, no Tab, no arrows, no function row, and it never reports a bare
 * modifier — so seeing one of these is proof that something physical is
 * attached. There is no API that answers the question directly: the Keyboard
 * API describes layout, not presence, and `navigator.maxTouchPoints` says
 * nothing about what is paired over Bluetooth.
 */
const HARDWARE_ONLY = new Set([
	'Escape',
	'Tab',
	'ArrowUp',
	'ArrowDown',
	'ArrowLeft',
	'ArrowRight',
	'Home',
	'End',
	'PageUp',
	'PageDown',
	'Insert',
	'Control',
	'Alt',
	'Meta',
	'ContextMenu'
]);

/**
 * What the keyboard situation is: how much screen the soft one covers, and
 * whether a physical one is attached.
 *
 * A mobile keyboard does not resize the layout viewport — `window.innerHeight`
 * is unchanged while it is up, and `position: fixed; bottom: 0` puts an element
 * *behind* it. Only the visual viewport moves, so that is what has to be
 * measured. This is the whole reason a Termux-style key bar needs script at
 * all: CSS alone cannot see the keyboard.
 *
 * Reports 0 on desktop and wherever the API is missing, which is the right
 * answer there — no keyboard, no inset.
 */
class KeyboardState {
	/** Pixels hidden at the bottom of the layout viewport. */
	inset = $state(0);

	/**
	 * True once a physical keyboard has made itself known.
	 *
	 * Starts false and can go back to false: a paired keyboard that is put away
	 * must not leave the interface permanently without the on-screen keys it
	 * replaced. Deliberately not persisted for the same reason — a phone that
	 * remembers a keyboard it no longer has is a phone with no Escape key.
	 */
	physical = $state(false);

	/** True once the inset is large enough to be a keyboard and not a toolbar. */
	get open(): boolean {
		return this.inset > 120;
	}

	constructor() {
		if (!browser) return;

		// Capture phase, and on the window: the terminal stops propagation on the
		// keys it handles, and this needs to see them all.
		window.addEventListener(
			'keydown',
			(event: KeyboardEvent) => {
				if (this.physical) return;
				// A modifier held down is as conclusive as a modifier pressed: a
				// soft keyboard has no way to send Ctrl+C.
				if (HARDWARE_ONLY.has(event.key) || /^F\d{1,2}$/.test(event.key)) this.physical = true;
				else if (event.ctrlKey || event.altKey || event.metaKey) this.physical = true;
			},
			{ capture: true, passive: true }
		);

		const viewport = window.visualViewport;
		if (!viewport) return;

		const measure = () => {
			// What the layout viewport has that the visual one does not: the
			// keyboard, plus any browser chrome that slid in with it.
			const hidden = window.innerHeight - viewport.height - viewport.offsetTop;
			this.inset = Math.max(0, Math.round(hidden));

			// The on-screen keyboard coming up is proof the physical one is gone,
			// or was never there: Android hides the soft keyboard while a hardware
			// one is connected. This is what makes the detection reversible
			// without asking the user anything.
			if (this.open) this.physical = false;
		};

		measure();
		viewport.addEventListener('resize', measure);
		viewport.addEventListener('scroll', measure);
	}
}

/**
 * Module-level singleton: one set of viewport listeners for the application
 * rather than one per component that cares.
 */
export const keyboard = new KeyboardState();
