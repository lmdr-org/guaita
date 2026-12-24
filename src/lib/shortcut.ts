/**
 * Keyboard shortcuts, recorded rather than typed.
 *
 * A shortcut written by hand has to be parsed, and every layout spells its keys
 * differently — `*` is unshifted on a numeric pad, shifted on AZERTY, somewhere
 * else entirely on QWERTY. Capturing the keystroke sidesteps the whole question:
 * whatever the user actually pressed is what gets stored, modifiers included.
 */

export type Shortcut = {
	ctrl: boolean;
	alt: boolean;
	shift: boolean;
	meta: boolean;
	/** `KeyboardEvent.key`, as reported. */
	key: string;
};

export const DEFAULT_TOOLBOX_SHORTCUT: Shortcut = {
	ctrl: true,
	alt: false,
	shift: false,
	meta: false,
	key: '*'
};

/** Modifier keys alone are not a shortcut. */
const MODIFIER_KEYS = new Set(['Control', 'Alt', 'Shift', 'Meta']);

export function fromEvent(event: KeyboardEvent): Shortcut | undefined {
	if (MODIFIER_KEYS.has(event.key)) return undefined;
	return {
		ctrl: event.ctrlKey,
		alt: event.altKey,
		shift: event.shiftKey,
		meta: event.metaKey,
		key: event.key
	};
}

export function matches(shortcut: Shortcut, event: KeyboardEvent): boolean {
	return (
		event.ctrlKey === shortcut.ctrl &&
		event.altKey === shortcut.alt &&
		event.metaKey === shortcut.meta &&
		// Shift is compared through the key itself: on a layout where the key
		// needs Shift, requiring both would never match.
		event.key === shortcut.key
	);
}

export function format(shortcut: Shortcut): string {
	const parts: string[] = [];
	if (shortcut.ctrl) parts.push('Ctrl');
	if (shortcut.alt) parts.push('Alt');
	if (shortcut.shift && shortcut.key.length > 1) parts.push('Shift');
	if (shortcut.meta) parts.push('Meta');
	parts.push(shortcut.key.length === 1 ? shortcut.key : shortcut.key);
	return parts.join('+');
}

/** Ignores keystrokes aimed at a field or a terminal. */
export function isTyping(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	if (target.isContentEditable) return true;
	return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}
