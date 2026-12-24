import assert from 'node:assert/strict';
import { test } from 'node:test';
import { kept } from './kept.ts';

function browserWith(values: Record<string, string>, full = false) {
	const held = new Map(Object.entries(values));
	const storage = {
		getItem: (key: string) => held.get(key) ?? null,
		setItem: (key: string, value: string) => {
			if (full) throw new Error('QuotaExceededError');
			held.set(key, value);
		},
		removeItem: (key: string) => void held.delete(key)
	} as unknown as Storage;
	return { storage, held };
}

test('a preference kept before the rename is found, and moved', () => {
	const { storage, held } = browserWith({ 'kubeye.namespace': 'media' });
	assert.equal(kept(storage, 'guaita.namespace'), 'media');
	assert.deepEqual([...held], [['guaita.namespace', 'media']]);
});

test('the present name wins over the old one, even when it says nothing', () => {
	const { storage } = browserWith({ 'kubeye.toolbox': '{"namespace":"a"}', 'guaita.toolbox': '' });
	assert.equal(kept(storage, 'guaita.toolbox'), '');
});

test('nothing kept is nothing, and a full browser still answers', () => {
	assert.equal(kept(browserWith({}).storage, 'guaita.fonts'), null);
	const { storage, held } = browserWith({ 'kubeye.context': 'breakwater' }, true);
	assert.equal(kept(storage, 'guaita.context'), 'breakwater');
	assert.deepEqual([...held], [['kubeye.context', 'breakwater']]);
});
