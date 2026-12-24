import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pairingLink, readPairingLink } from './pairing-link';

test('what the web application draws is what the phone reads', () => {
	for (const host of ['guaita.example.com', 'guaita.example.com:8443', '203.0.113.20:5173']) {
		const pairing = { host, code: 'ABC-DEF-GHJ' };
		assert.deepEqual(readPairingLink(pairingLink(pairing)), pairing);
	}
});

test('a code drawn by a server from before the new name still pairs', () => {
	assert.deepEqual(readPairingLink('kubeye://pair?h=kubeye.example.com&c=ABC-DEF-GHJ'), {
		host: 'kubeye.example.com',
		code: 'ABC-DEF-GHJ'
	});
});

test('any other QR code is refused', () => {
	for (const text of [
		'',
		'hello',
		'https://example.com/pair?h=guaita.example.com&c=ABC-DEF-GHJ',
		'guaita://other?h=guaita.example.com&c=ABC-DEF-GHJ',
		'guaita://pair?h=guaita.example.com',
		'guaita://pair?c=ABC-DEF-GHJ',
		'guaita://pair?h=guaita.example.com&c=ABC'
	]) {
		assert.equal(readPairingLink(text), undefined, text);
	}
});

test('a host that is more than a host is refused', () => {
	for (const host of [
		'guaita.example.com/elsewhere',
		['guaita.example.com', 'elsewhere.example'].join('@'),
		'https://guaita.example.com',
		'guaita.example.com?x=1',
		'guaita.example.com#x',
		'two words'
	]) {
		const text = `guaita://pair?h=${encodeURIComponent(host)}&c=ABC-DEF-GHJ`;
		assert.equal(readPairingLink(text), undefined, host);
	}
});
