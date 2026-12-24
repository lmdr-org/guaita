import { mode, setMode, userPrefersMode } from 'mode-watcher';
import { isNative } from '$lib/transport';

/** What the user can choose. `system` follows the OS and keeps following it. */
export const THEME_MODES = ['light', 'dark', 'system'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

/**
 * Surfaces the native chrome has to match.
 *
 * These are `--background` from layout.css, resolved to hex because the
 * consumers cannot read a stylesheet: the `theme-color` meta tag, the Android
 * window background, and the status-bar scrim are all set from JavaScript or
 * from Kotlin. A drift here shows up as a one-pixel seam between the header
 * and the status bar, so the two values are stated once and shared.
 *
 * Mirrored in `app.html` (which runs before this module exists) and in
 * `MainActivity.kt` (which runs before the webview exists).
 */
export const THEME_COLORS = { light: '#f4f6f8', dark: '#0b0f12' } as const;

/**
 * The application's theme.
 *
 * Wraps mode-watcher rather than re-exporting it, for the same reason
 * `media.svelte.ts` wraps `matchMedia`: the rest of the application should ask
 * "is it dark" and not know which library answered. It also gives one place to
 * hang the native side, which has no equivalent in the library.
 */
export const theme = {
	/** What the user chose — including `system`, which is not a colour. */
	get preference(): ThemeMode {
		return userPrefersMode.current;
	},

	/**
	 * What is on screen right now. Defaults to dark while mode-watcher is still
	 * making up its mind, so no consumer ever has to handle `undefined` — and
	 * dark is what `app.html` has already painted.
	 */
	get resolved(): 'light' | 'dark' {
		return mode.current ?? 'dark';
	},

	get dark(): boolean {
		return this.resolved === 'dark';
	},

	set(next: ThemeMode): void {
		setMode(next);
	},

	/**
	 * Light → dark → system → light.
	 *
	 * A three-way cycle and not a toggle: `system` is the only setting that
	 * keeps tracking the OS, and dropping it from the quick control would mean
	 * it can only ever be reached from Settings.
	 */
	cycle(): void {
		const index = THEME_MODES.indexOf(this.preference);
		setMode(THEME_MODES[(index + 1) % THEME_MODES.length]);
	}
};

declare global {
	interface Window {
		/**
		 * Android's system bars, exposed to the page by `MainActivity`.
		 *
		 * Only ever present inside the APK, so the optional call below is a
		 * no-op on the web and on the desktop build.
		 */
		AndroidSystemBars?: { setLightBackground(light: boolean): void };
	}
}

/**
 * Repaints the chrome the webview does not own.
 *
 * Two platforms, two mechanisms, for the same reason: the frame around the page
 * is drawn by the system, which colours it from the *OS* theme. An application
 * that switches to light while the phone is in dark mode ends up with white
 * icons on its own white header — the clock and the battery simply vanish — and
 * a desktop window keeps a dark title bar around a light page.
 *
 * Android goes through the `AndroidSystemBars` bridge rather than through a
 * Tauri command: one boolean in one direction needs no `jni` crate and no
 * Rust that only the CI can compile. Desktop goes through `set_native_theme`,
 * because a title bar is the window manager's and only Rust can reach it.
 *
 * Failures are swallowed on purpose. This is cosmetic, and a toast saying
 * "could not tint the status bar" would be worse than the mismatch it reports.
 */
export async function paintNativeChrome(dark: boolean): Promise<void> {
	if (!isNative()) return;

	if (typeof window !== 'undefined' && window.AndroidSystemBars) {
		window.AndroidSystemBars.setLightBackground(!dark);
		return;
	}

	try {
		const { invoke } = await import('@tauri-apps/api/core');
		await invoke('set_native_theme', { dark });
	} catch {
		// Older build, or a platform with no frame to paint.
	}
}
