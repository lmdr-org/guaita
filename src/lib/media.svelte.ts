/**
 * Viewport breakpoints, as runes.
 *
 * Most of the responsive work belongs in CSS. This exists for the cases CSS
 * cannot express: choosing a *different component* (a bottom sheet on a phone,
 * a centred dialog on a desktop) and deciding how many table columns are worth
 * fetching and rendering.
 *
 * One listener per breakpoint for the whole application, set up at module load.
 */
function watch(query: string) {
	let matches = $state(false);

	if (typeof window !== 'undefined') {
		const mq = window.matchMedia(query);
		matches = mq.matches;
		mq.addEventListener('change', (e) => (matches = e.matches));
	}

	return {
		get current() {
			return matches;
		}
	};
}

/** Tailwind's `md`. Above it: a sidebar, no bottom bar. */
const md = watch('(min-width: 48rem)');
/** Tailwind's `lg`. Above it: room for the `-o wide` columns. */
const lg = watch('(min-width: 64rem)');

export const media = {
	get desktop() {
		return md.current;
	},
	get wide() {
		return lg.current;
	}
};
