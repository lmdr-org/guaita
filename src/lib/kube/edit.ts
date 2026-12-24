import { dump, load } from 'js-yaml';
import type { KubeObject } from './types';

/**
 * Turning an object into something worth editing, and back.
 *
 * Kept out of the component because these are the rules that decide whether a
 * save is safe, and a rule buried in a Svelte file is a rule nobody tests.
 */

/**
 * Fields the apiserver writes and the user never should.
 *
 * `managedFields` is often half the document and means nothing to a human —
 * recent kubectl hides it on `edit` too. The rest are assigned at creation:
 * sending a different value back is either rejected or silently ignored, and
 * leaving them in the buffer invites someone to try.
 *
 * `resourceVersion` is deliberately *not* here. It is what makes the save
 * optimistic: the apiserver refuses a PUT carrying a stale one, which is how a
 * concurrent edit gets noticed instead of overwritten.
 */
const READ_ONLY_METADATA = [
	'managedFields',
	'creationTimestamp',
	'generation',
	'uid',
	'selfLink'
] as const;

/** The YAML a person should be handed when they ask to edit this object. */
export function editableYaml(object: KubeObject): string {
	const metadata = { ...(object.metadata as Record<string, unknown>) };
	for (const field of READ_ONLY_METADATA) delete metadata[field];

	// `status` stays. It is read-only for anything with a status subresource,
	// but not for everything, and silently dropping it would turn a save into a
	// deletion of fields the user never saw.
	return dump({ ...object, metadata }, { lineWidth: 100, noRefs: true, sortKeys: false });
}

/** Why a buffer cannot be saved, in words the editor can show as-is. */
export class InvalidEdit extends Error {
	constructor(
		message: string,
		/** 1-based, when the failure is a parse error with a position. */
		readonly line?: number
	) {
		super(message);
		this.name = 'InvalidEdit';
	}
}

const identity = (o: KubeObject) =>
	`${o.apiVersion}/${o.kind}/${o.metadata?.namespace ?? ''}/${o.metadata?.name}`;

/**
 * Parses the buffer and checks it still describes the object being edited.
 *
 * The identity check is not pedantry. The save is a PUT to the URL of the
 * *original* object: renaming `metadata.name` in the buffer would not create
 * anything, it would ask the apiserver to give the old object a new name, and
 * the error that comes back says nothing about the line that caused it.
 * Changing `kind` is worse — the URL no longer matches the body at all.
 *
 * @param original the object as it was read, for comparison
 */
export function parseEdited(text: string, original: KubeObject): KubeObject {
	let parsed: unknown;
	try {
		parsed = load(text);
	} catch (e) {
		const mark = (e as { mark?: { line?: number } }).mark;
		const reason = (e as { reason?: string }).reason ?? (e as Error).message;
		throw new InvalidEdit(reason, mark?.line !== undefined ? mark.line + 1 : undefined);
	}

	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new InvalidEdit('A Kubernetes object is a mapping, not a list or a scalar.');
	}

	const object = parsed as KubeObject;

	if (!object.apiVersion || !object.kind) {
		throw new InvalidEdit('apiVersion and kind are both required.');
	}
	if (!object.metadata?.name) {
		throw new InvalidEdit('metadata.name is required.');
	}

	if (identity(object) !== identity(original)) {
		throw new InvalidEdit(
			'apiVersion, kind, name and namespace identify the object being saved: ' +
				'they cannot be changed here. Delete and recreate instead.'
		);
	}

	return object;
}

/**
 * True when the buffer differs from the object in more than formatting.
 *
 * Compared as re-serialised YAML rather than as text: reordering keys or
 * reflowing a long value is not a change worth warning about on the way out,
 * and comparing the raw strings would flag every one of them.
 */
export function hasEdits(text: string, original: KubeObject): boolean {
	try {
		return (
			dump(parseEdited(text, original), { lineWidth: 100, noRefs: true, sortKeys: true }) !==
			dump(load(editableYaml(original)), { lineWidth: 100, noRefs: true, sortKeys: true })
		);
	} catch {
		// Unparseable, or renamed: either way there is something in there the
		// user would not want thrown away without being asked.
		return true;
	}
}
