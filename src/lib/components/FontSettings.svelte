<script lang="ts">
	import {
		DEFAULT_FONTS,
		FONT_SUGGESTIONS,
		FONT_TARGETS,
		MAX_FONT_SIZE,
		MIN_FONT_SIZE,
		type FontTarget
	} from '$lib/stores/app.svelte';
	import { getAppState } from '$lib/stores/context';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import MinusIcon from '@lucide/svelte/icons/minus';
	import PlusIcon from '@lucide/svelte/icons/plus';

	const app = getAppState();

	const LABELS: Record<FontTarget, string> = {
		shell: 'Shell',
		logs: 'Logs',
		yaml: 'YAML',
		describe: 'Describe',
		events: 'Events'
	};

	/** Monospace surfaces are the ones where the family is worth choosing. */
	const MONOSPACE: Record<FontTarget, boolean> = {
		shell: true,
		logs: true,
		yaml: true,
		describe: false,
		events: false
	};
</script>

<div class="flex flex-col gap-4">
	{#each FONT_TARGETS as target (target)}
		{@const font = app.fonts[target]}
		<div class="flex flex-col gap-1.5">
			<div class="flex items-center gap-2">
				<span class="flex-1 text-sm font-medium">{LABELS[target]}</span>
				<Button
					size="icon"
					variant="outline"
					class="size-7"
					aria-label="Smaller"
					disabled={font.size <= MIN_FONT_SIZE}
					onclick={() => app.setFontSize(target, font.size - 1)}
				>
					<MinusIcon class="size-3.5" />
				</Button>
				<span class="w-12 text-center text-sm tabular-nums">{font.size}px</span>
				<Button
					size="icon"
					variant="outline"
					class="size-7"
					aria-label="Larger"
					disabled={font.size >= MAX_FONT_SIZE}
					onclick={() => app.setFontSize(target, font.size + 1)}
				>
					<PlusIcon class="size-3.5" />
				</Button>
			</div>

			{#if MONOSPACE[target]}
				<Input
					value={font.family === DEFAULT_FONTS[target].family ? '' : font.family}
					placeholder={DEFAULT_FONTS[target].family}
					list="guaita-fonts"
					autocapitalize="off"
					spellcheck="false"
					class="h-8 text-xs"
					style="font-family: {font.family};"
					oninput={(e: Event) =>
						app.setFontFamily(target, (e.currentTarget as HTMLInputElement).value)}
				/>
			{/if}
		</div>
	{/each}

	<!--
		Free text, with suggestions rather than a closed list: the font has to be
		installed on the device — the application ships none — and a name the
		browser cannot resolve simply falls through to the next entry in the stack
		instead of failing. Which also means a name that looks wrong here may just
		be a font this machine does not have.
	-->
	<datalist id="guaita-fonts">
		{#each FONT_SUGGESTIONS as suggestion (suggestion)}
			<option value={suggestion}></option>
		{/each}
	</datalist>

	<div>
		<Button size="sm" variant="ghost" onclick={() => app.resetFonts()}>Reset all</Button>
	</div>
</div>
