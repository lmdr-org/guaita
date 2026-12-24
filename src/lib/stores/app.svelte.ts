import { DEFAULT_TOOLBOX_SHORTCUT, type Shortcut } from '$lib/shortcut';
import { inDemo } from '$lib/demo/mode';
import { kept } from '$lib/kept';
import { gvrOf } from '$lib/kube/discovery';
import type {
	KubeContext,
	KubeTransport,
	PermissionSet,
	SessionInfo,
	ToolboxConfig
} from '$lib/kube/transport';
import { ALLOW_ALL } from '$lib/kube/transport';
import type { ApiResourceIndex, ListResult } from '$lib/kube/types';

const NAMESPACE_KEY = 'guaita.namespace';
const FAVOURITES_KEY = 'guaita.favourites';
const SHORTCUT_KEY = 'guaita.toolboxShortcut';
const FONT_KEY = 'guaita.fonts';
const TOOLBOX_KEY = 'guaita.toolbox';

/** Every resource, with no namespace filter. */
export const ALL_NAMESPACES = '';

/**
 * Global application state: everything that does not depend on the current
 * view.
 *
 * Discovery is cached for ten minutes. It costs about thirty requests at
 * startup — fine once, unbearable on every navigation.
 */
export class AppState {
	discovery = $state<ApiResourceIndex | undefined>(undefined);
	discoveryError = $state<string | undefined>(undefined);
	namespaces = $state<string[]>([]);
	namespace = $state<string>(ALL_NAMESPACES);
	session = $state<SessionInfo | undefined>(undefined);
	permissions = $state<PermissionSet>(ALLOW_ALL);
	/** Every context the transport can reach. Empty when there is no choice. */
	contexts = $state<KubeContext[]>([]);
	/** Name of the active context, as the transport reports it. */
	context = $state<string | undefined>(undefined);
	/**
	 * Bumped on every context switch.
	 *
	 * Reading it inside an effect is what makes that effect restart when the
	 * cluster changes. Discovery being replaced already invalidates most views
	 * on its own, but incidentally: this makes it deliberate. Showing one
	 * cluster's pods under another cluster's name is precisely the failure this
	 * application exists to avoid.
	 */
	epoch = $state(0);
	/** Pinned GVR keys, in the order the user chose. */
	favourites = $state<string[]>([]);
	/** Opens or closes the toolbox window. Rebindable from Settings. */
	toolboxShortcut = $state<Shortcut>(DEFAULT_TOOLBOX_SHORTCUT);

	/**
	 * Locally configured toolbox.
	 *
	 * The web build learns where the toolbox is from `/api/session`. The native
	 * build has no server to ask — it talks to the apiserver directly — so it
	 * has to be told. This doubles as an override on the web, for pointing at a
	 * different pod without redeploying.
	 */
	toolboxOverride = $state<ToolboxConfig | null>(null);

	fonts = $state<Record<FontTarget, { size: number; family: string }>>(
		structuredClone(DEFAULT_FONTS)
	);

	#transport: KubeTransport;
	#discoveryPromise: Promise<ApiResourceIndex> | undefined;

	constructor(transport: KubeTransport) {
		this.#transport = transport;
		this.namespace = read(NAMESPACE_KEY, ALL_NAMESPACES);
		this.favourites = readJson<string[]>(FAVOURITES_KEY, DEFAULT_FAVOURITES);
		this.toolboxShortcut = readJson<Shortcut>(SHORTCUT_KEY, DEFAULT_TOOLBOX_SHORTCUT);
		this.toolboxOverride = readJson<ToolboxConfig | null>(TOOLBOX_KEY, null);
		const stored = readJson<Partial<Record<FontTarget, { size?: number; family?: string }>>>(
			FONT_KEY,
			{}
		);
		this.fonts = Object.fromEntries(
			FONT_TARGETS.map((t) => [
				t,
				{
					size: clampFontSize(stored[t]?.size ?? DEFAULT_FONTS[t].size),
					family: stored[t]?.family || DEFAULT_FONTS[t].family
				}
			])
		) as Record<FontTarget, { size: number; family: string }>;
	}

	/** The context object currently in use, when there is one. */
	get currentContext(): KubeContext | undefined {
		return this.contexts.find((c) => c.name === this.context);
	}

	/** Cluster the active context points at. */
	get cluster(): string | undefined {
		return this.currentContext?.cluster;
	}

	/**
	 * Clusters, each with the contexts that reach it, in kubeconfig order.
	 *
	 * A kubeconfig routinely holds several contexts against one apiserver — a
	 * full-rights one and a read-only one, or one per default namespace — so the
	 * interface picks the cluster first and the context within it second.
	 */
	get clusters(): Array<{ name: string; contexts: KubeContext[] }> {
		const byCluster = new Map<string, KubeContext[]>();
		for (const context of this.contexts) {
			const existing = byCluster.get(context.cluster);
			if (existing) existing.push(context);
			else byCluster.set(context.cluster, [context]);
		}
		return [...byCluster].map(([name, contexts]) => ({ name, contexts }));
	}

	/** What the interface should use: the local setting wins over the server's. */
	get toolbox(): ToolboxConfig | null {
		return this.toolboxOverride ?? this.session?.toolbox ?? null;
	}

	setToolbox(config: ToolboxConfig | null): void {
		this.toolboxOverride = config;
		write(TOOLBOX_KEY, config ? JSON.stringify(config) : '');
	}

	get transport(): KubeTransport {
		return this.#transport;
	}

	async load(): Promise<void> {
		// Contexts first, and awaited: discovery goes to whichever cluster the
		// transport is pointed at, so asking it before the transport has settled
		// on a context is how the first screen after a reload comes from the
		// deployment's default instead of the one that was last chosen.
		await this.#loadContexts();
		await Promise.all([this.ensureDiscovery(), this.#loadSession()]);
		await this.#loadNamespaces();
		await this.#loadPermissions();
	}

	/**
	 * Switches cluster, or switches identity within one.
	 *
	 * Everything cached is about the cluster we are leaving: the type index, the
	 * namespace list and the permission set are all wrong the moment the
	 * transport is re-pointed. They are cleared *before* the reload so the
	 * interface shows "loading" rather than the previous cluster's contents
	 * under the new cluster's name.
	 */
	async setContext(name: string): Promise<void> {
		if (name === this.context) return;

		await this.#transport.useContext(name);
		this.context = name;

		this.discovery = undefined;
		this.discoveryError = undefined;
		this.#discoveryPromise = undefined;
		this.namespaces = [];
		this.permissions = ALLOW_ALL;

		// The namespace is a property of the cluster we just left. A context that
		// declares its own default gets it; otherwise we fall back to "all",
		// which is the only scope guaranteed to exist everywhere.
		const target = this.contexts.find((c) => c.name === name);
		this.setNamespace(target?.namespace ?? ALL_NAMESPACES);

		this.epoch += 1;

		await Promise.all([this.ensureDiscovery(true), this.#loadSession()]);
		await this.#loadNamespaces();
		await this.#loadPermissions();
	}

	/**
	 * Switches to a cluster, keeping the context if one is already active there.
	 *
	 * Otherwise its first context: picking a cluster is a coarse gesture, and
	 * being asked a second question before anything is shown would make it a
	 * two-step operation for the common case of one context per cluster.
	 */
	async setCluster(cluster: string): Promise<void> {
		const candidates = this.contexts.filter((c) => c.cluster === cluster);
		if (!candidates.length || candidates.some((c) => c.name === this.context)) return;
		await this.setContext(candidates[0].name);
	}

	/**
	 * Re-reads the catalog after the kubeconfig itself changed.
	 *
	 * Native only in practice: importing or forgetting a kubeconfig replaces
	 * the whole set of contexts, which no amount of switching would have done.
	 */
	async reloadContexts(): Promise<void> {
		await this.#loadContexts();
		this.epoch += 1;
		await this.ensureDiscovery(true);
		await this.#loadNamespaces();
		await this.#loadPermissions();
	}

	async #loadContexts(): Promise<void> {
		try {
			const catalog = await this.#transport.contexts();
			this.contexts = catalog.contexts;
			this.context = catalog.current;
		} catch {
			// One apiserver and no way to change it is a valid deployment. The
			// pickers hide themselves rather than showing a control that fails.
			this.contexts = [];
			this.context = undefined;
		}
	}

	ensureDiscovery(force = false): Promise<ApiResourceIndex> {
		const fresh = this.discovery && Date.now() - this.discovery.fetchedAt < 600_000;
		if (!force && fresh) return Promise.resolve(this.discovery!);
		if (!force && this.#discoveryPromise) return this.#discoveryPromise;

		// Only the last one asked for may speak: an answer of the cluster we just
		// left would otherwise describe the one we are on.
		const current = () => this.#discoveryPromise === promise;
		const promise: Promise<ApiResourceIndex> = this.#transport
			.discovery()
			.then((index) => {
				if (current()) {
					this.discovery = index;
					this.discoveryError = undefined;
				}
				return index;
			})
			.catch((e: unknown) => {
				if (current()) this.discoveryError = e instanceof Error ? e.message : String(e);
				throw e;
			})
			.finally(() => {
				if (current()) this.#discoveryPromise = undefined;
			});

		return (this.#discoveryPromise = promise);
	}

	setFontSize(target: FontTarget, size: number): void {
		this.#setFont(target, { size: clampFontSize(size) });
	}

	setFontFamily(target: FontTarget, family: string): void {
		this.#setFont(target, { family: family.trim() || DEFAULT_FONTS[target].family });
	}

	resetFonts(): void {
		this.fonts = structuredClone(DEFAULT_FONTS);
		write(FONT_KEY, JSON.stringify(this.fonts));
	}

	#setFont(target: FontTarget, patch: Partial<{ size: number; family: string }>): void {
		this.fonts = { ...this.fonts, [target]: { ...this.fonts[target], ...patch } };
		write(FONT_KEY, JSON.stringify(this.fonts));
	}

	setToolboxShortcut(shortcut: Shortcut): void {
		this.toolboxShortcut = shortcut;
		write(SHORTCUT_KEY, JSON.stringify(shortcut));
	}

	setNamespace(namespace: string): void {
		this.namespace = namespace;
		write(NAMESPACE_KEY, namespace);
		void this.#loadPermissions();
	}

	toggleFavourite(key: string): void {
		this.favourites = this.favourites.includes(key)
			? this.favourites.filter((k) => k !== key)
			: [...this.favourites, key];
		write(FAVOURITES_KEY, JSON.stringify(this.favourites));
	}

	async #loadSession(): Promise<void> {
		try {
			this.session = (await this.#transport.session?.()) ?? this.session;
		} catch {
			// Identity is a display convenience: its absence must not stop the
			// application from working.
		}
	}

	async #loadNamespaces(): Promise<void> {
		const resource = this.discovery?.byKey['/v1/namespaces'];
		if (!resource) return;
		try {
			const list = (await this.#transport.list(gvrOf(resource), {
				format: 'metadata'
			})) as ListResult;
			this.namespaces = list.items.map((n) => n.metadata.name).sort();
		} catch {
			// Without permission to list namespaces the picker stays empty and
			// the user works across "all" — which is still correct.
			this.namespaces = [];
		}
	}

	async #loadPermissions(): Promise<void> {
		const { epoch, namespace } = this;
		// Unknown is not refused: the actions stay, and the apiserver answers for
		// itself. A cluster that does not answer says so elsewhere.
		const permissions = await this.#transport
			.permissions(namespace || 'default')
			.catch(() => ALLOW_ALL);
		if (epoch === this.epoch && namespace === this.namespace) this.permissions = permissions;
	}
}

/** The seven resources people actually open from a phone. */
/**
 * Reading surfaces, each with its own size and family.
 *
 * Separate rather than one global scale because they are read differently:
 * logs and YAML are scanned in bulk and win from being small, a shell is typed
 * into and wins from being legible, describe is prose.
 *
 * A pixel count and not a factor, because xterm takes a number and nothing
 * else — it draws to a canvas and never reads the stylesheet.
 */
export const FONT_TARGETS = ['shell', 'logs', 'yaml', 'describe', 'events'] as const;
export type FontTarget = (typeof FONT_TARGETS)[number];

/** Below 9px a terminal is unreadable; above 24px a log line no longer fits. */
export const MIN_FONT_SIZE = 9;
export const MAX_FONT_SIZE = 24;

/** Bundled, so it resolves on Android too. See `static/fonts/README.md`. */
export const BUNDLED_MONO =
	"'CaskaydiaCove Nerd Font Mono', ui-monospace, SFMono-Regular, Menlo, monospace";

const SANS = 'inherit';

export const DEFAULT_FONTS: Record<FontTarget, { size: number; family: string }> = {
	// The shell gets the bundled font by default: it is the surface where the
	// icons matter, because that is where a prompt draws them.
	shell: { size: 12, family: BUNDLED_MONO },
	// Logs and YAML read in the application's own face, so a line copied from
	// either lines up with the table it came from.
	logs: { size: 12, family: BUNDLED_MONO },
	yaml: { size: 12, family: BUNDLED_MONO },
	describe: { size: 12, family: SANS },
	events: { size: 12, family: SANS }
};

/**
 * Families worth offering, and the reason the field stays free-text.
 *
 * The first entry is bundled with the application, so it resolves everywhere —
 * including the Android webview, which otherwise only sees system fonts. The
 * rest have to be installed on the device: a name the browser cannot resolve
 * falls through to the next entry in the stack rather than failing, which also
 * means a name that looks wrong here may just be a font this machine lacks.
 *
 * Nerd Font variants are listed because they carry the glyphs a shell prompt
 * draws — without one, powerline segments come out as boxes.
 */
export const FONT_SUGGESTIONS = [
	BUNDLED_MONO,
	'CaskaydiaCove Nerd Font',
	'CaskaydiaMono Nerd Font',
	'FiraCode Nerd Font',
	'JetBrainsMono Nerd Font',
	'MesloLGS NF',
	'ui-monospace, SFMono-Regular, Menlo, monospace'
];

const clampFontSize = (n: number) =>
	Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(n)));

const DEFAULT_FAVOURITES = [
	'/v1/pods',
	'apps/v1/deployments',
	'/v1/events',
	'/v1/nodes',
	'kustomize.toolkit.fluxcd.io/v1/kustomizations',
	'helm.toolkit.fluxcd.io/v2/helmreleases',
	'/v1/services'
];

/**
 * Where preferences are kept. A visit to the demo has its own, which go with
 * the tab: a namespace of the invented cluster must not become the filter of a
 * real one.
 */
function preferences(): Storage | undefined {
	try {
		return inDemo() ? sessionStorage : localStorage;
	} catch {
		// No storage at all: server-side, or a browser that forbids it.
		return undefined;
	}
}

function read(key: string, fallback: string): string {
	const storage = preferences();
	return (storage && kept(storage, key)) ?? fallback;
}

function readJson<T>(key: string, fallback: T): T {
	const raw = read(key, '');
	if (!raw) return fallback;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
}

function write(key: string, value: string): void {
	try {
		preferences()?.setItem(key, value);
	} catch {
		// Private browsing, quota full: losing a preference is not an error
		// worth surfacing.
	}
}
