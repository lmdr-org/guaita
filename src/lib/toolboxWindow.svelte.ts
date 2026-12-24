import { browser } from '$app/environment';

/**
 * The toolbox in a window of its own.
 *
 * `popup=yes` is what drops the address bar, the tabs and the bookmarks — a
 * terminal does not need any of it, and the browser chrome eats the rows that
 * matter. The page it opens carries `?bare`, which tells the layout to leave
 * out its own navigation as well: two chromes around one terminal is one too
 * many.
 *
 * A single named window is reused, so pressing the shortcut twice does not
 * leave two sessions running against the same pod.
 */

const NAME = 'guaita-toolbox';
const FEATURES = 'popup=yes,width=1000,height=640,menubar=no,toolbar=no,location=no,status=no';

class ToolboxWindow {
	#handle: Window | null = null;

	get open(): boolean {
		return !!this.#handle && !this.#handle.closed;
	}

	/** Opens, or focuses if it is already there. */
	show(): void {
		if (!browser) return;

		if (this.open) {
			this.#handle!.focus();
			return;
		}
		this.#handle = window.open('/toolbox?bare', NAME, FEATURES);
	}

	hide(): void {
		if (this.open) this.#handle!.close();
		this.#handle = null;
	}

	/**
	 * What the shortcut does. Closing rather than merely blurring is deliberate:
	 * a hidden window still holds an exec session against the apiserver, and a
	 * shell nobody can see is a shell nobody will close.
	 */
	toggle(): void {
		if (this.open) this.hide();
		else this.show();
	}
}

export const toolboxWindow = new ToolboxWindow();
