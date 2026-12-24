/**
 * Lets `node --test` import the application's own modules as they are written.
 *
 * Vite resolves `$lib/…`, extensionless imports, SvelteKit's virtual modules and
 * runes; Node does none of it. These hooks do just that much, so that a store or
 * a server module is tested as shipped rather than through a copy written to
 * suit the test.
 *
 *   node --import ./scripts/test-hooks.mjs --test 'src/**\/*.test.ts'
 */
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compileModule } from 'svelte/compiler';

const LIB = new URL('../src/lib/', import.meta.url);

/** `$env/dynamic/private` is a live view of the environment: so is this one. */
const VIRTUAL = {
	'$env/dynamic/private': 'export const env = process.env;'
};

function withExtension(url) {
	const path = fileURLToPath(url);
	for (const candidate of [path, `${path}.ts`, `${path}.js`, `${path}/index.ts`]) {
		if (/\.[cm]?[jt]s$/.test(candidate) && existsSync(candidate))
			return pathToFileURL(candidate).href;
	}
	return undefined;
}

registerHooks({
	resolve(specifier, context, next) {
		if (specifier in VIRTUAL) return { url: `virtual:${specifier}`, shortCircuit: true };
		const local = specifier.startsWith('$lib/')
			? new URL(specifier.slice('$lib/'.length), LIB)
			: specifier.startsWith('.') && context.parentURL?.startsWith('file:')
				? new URL(specifier, context.parentURL)
				: undefined;
		const url = local && !local.pathname.includes('/node_modules/') && withExtension(local);
		return url ? { url, shortCircuit: true } : next(specifier, context);
	},
	load(url, context, next) {
		if (url.startsWith('virtual:')) {
			return {
				format: 'module',
				source: VIRTUAL[url.slice('virtual:'.length)],
				shortCircuit: true
			};
		}
		if (!url.startsWith('file:') || url.includes('/node_modules/') || !url.endsWith('.ts')) {
			return next(url, context);
		}
		// `transform` and not `strip`: the error classes use parameter properties,
		// which TypeScript compiles and type stripping refuses.
		let source = stripTypeScriptTypes(readFileSync(fileURLToPath(url), 'utf8'), {
			mode: 'transform'
		});
		if (url.endsWith('.svelte.ts')) {
			// Server output: `$state` becomes a plain field, which is all the logic
			// of a store needs. What depends on effects belongs in the browser.
			source = compileModule(source, { generate: 'server', filename: fileURLToPath(url) }).js.code;
		}
		return { format: 'module', source, shortCircuit: true };
	}
});
