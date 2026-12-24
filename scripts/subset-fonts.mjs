/**
 * Cuts the text faces out of the bundled Nerd Fonts.
 *
 *   pnpm dlx --package subset-font@2.10.0 -c 'node scripts/subset-fonts.mjs'
 *
 * The characters are the ones the `-text` faces of `src/routes/layout.css`
 * declare in `unicode-range`: written once, so the file and the rule that asks
 * for it cannot disagree. `subset-font` is not a dependency of the project, it
 * serves the day the font changes.
 */
import { createRequire } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

// `pnpm dlx` puts the package next to the binaries it adds to the path.
const places = (process.env.PATH ?? '').split(delimiter).map((dir) => join(dir, '..', 'x.js'));
const from = [import.meta.url, ...places].find((place) => {
	try {
		return !!createRequire(place).resolve('subset-font');
	} catch {
		return false;
	}
});
if (!from) {
	console.error('subset-font is missing: see the command at the top of this file');
	process.exit(1);
}
const subsetFont = createRequire(from)('subset-font');

const root = new URL('..', import.meta.url).pathname;
const css = await readFile(join(root, 'src/routes/layout.css'), 'utf8');
const faces = [...css.matchAll(/@font-face \{[^}]*\}/g)].map(([face]) => face);

for (const face of faces) {
	const [, name] = /url\('\/fonts\/([\w-]+)-text\.woff2'\)/.exec(face) ?? [];
	if (!name) continue;
	const ranges = /unicode-range:([^;]+);/.exec(face)[1].matchAll(/U\+([\dA-F]+)(?:-([\dA-F]+))?/g);
	let text = '';
	for (const [, first, last = first] of ranges) {
		for (let c = parseInt(first, 16); c <= parseInt(last, 16); c++) text += String.fromCodePoint(c);
	}
	const whole = await readFile(join(root, `static/fonts/${name}.woff2`));
	const cut = await subsetFont(whole, text, { targetFormat: 'woff2' });
	await writeFile(join(root, `static/fonts/${name}-text.woff2`), cut);
	console.log(`${name}: ${whole.length} -> ${cut.length} bytes`);
}
