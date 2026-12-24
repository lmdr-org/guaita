import tailwindcss from '@tailwindcss/vite';
import adapterNode from '@sveltejs/adapter-node';
import adapterStatic from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, loadEnv, type PluginOption } from 'vite';
import { attachExec } from './server/exec.js';

// One codebase, two build targets.
//
//   web    -> adapter-node: the browser cannot talk to the apiserver (CORS, a
//             private CA, credentials), so it needs the /api/k8s/* proxy.
//   Tauri  -> adapter-static in SPA mode: Tauri serves files from disk, there
//             is no server at runtime. The +server.ts routes are simply absent
//             from the static output, which adapter-static accepts as soon as
//             `fallback` is set.
//
// The Tauri CLI exports TAURI_ENV_* for everything it launches; TAURI=1 is the
// manual escape hatch (`pnpm build:tauri`).
const isTauri = !!process.env.TAURI || !!process.env.TAURI_ENV_PLATFORM;

//   demo   -> adapter-static too, with the invented cluster as its only one:
//             a folder any static host can serve. DEMO_BASE is the path it is
//             published under, when that is not the root of the domain.
const isDemo = !!process.env.DEMO;
if (isDemo) process.env.VITE_DEMO = '1';

const devHosts = (loadEnv('development', process.cwd(), 'DEV_').DEV_HOSTS ?? '')
	.split(',')
	.filter(Boolean);

/**
 * Gives `pnpm dev` the same `/api/exec` endpoint the production wrapper adds.
 *
 * Without it the terminal would only exist in a built image, which is exactly
 * the kind of gap you discover on the day you deploy.
 */
function execPlugin(mode: string): PluginOption {
	return {
		name: 'guaita-exec',
		apply: 'serve',
		configureServer(server) {
			if (!server.httpServer) return;
			// Vite keeps `.env` out of `process.env`; the handler is given the
			// same view SvelteKit gets.
			attachExec(server.httpServer, { ...process.env, ...loadEnv(mode, process.cwd(), '') });
		}
	};
}

export default defineConfig(({ mode }) => ({
	plugins: [
		execPlugin(mode),
		tailwindcss(),
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},

			// The service worker exists for PWA installation of the website. In a
			// Tauri webview it serves no purpose and the custom protocol does not
			// support it: we register it ourselves, on the web only.
			serviceWorker: { register: false },

			...(isDemo ? { paths: { base: (process.env.DEMO_BASE ?? '') as '' | `/${string}` } } : {}),

			adapter: isTauri
				? adapterStatic({ pages: 'build-tauri', assets: 'build-tauri', fallback: 'index.html' })
				: isDemo
					? adapterStatic({ pages: 'build-demo', assets: 'build-demo', fallback: 'index.html' })
					: adapterNode({ out: 'build' })
		})
	],

	// The licences of what is bundled travel with the bundle.
	build: { license: { fileName: 'licenses.md' } },

	// Tauri drives the dev server: fixed port, and we do not hide its errors.
	clearScreen: false,
	server: {
		port: 5173,
		strictPort: isTauri,
		host: process.env.TAURI_DEV_HOST || false,
		watch: { ignored: ['**/src-tauri/**', '**/build/**', '**/build-tauri/**', '**/build-demo/**'] },
		// Names this server answers to when it is reached through a proxy:
		// DEV_HOSTS=dev.example.com in `.env`.
		allowedHosts: devHosts
	}
}));
