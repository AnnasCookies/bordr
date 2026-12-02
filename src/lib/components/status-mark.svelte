<script lang="ts">
	import { prefs } from '#lib/prefs.svelte.js';
	import { STATUS_INK, STATUS_RAIL, STATUS_SYMBOL, STATUS_WORD } from '#lib/theme.js';

	/**
	 * An agent's status, in whichever form the reader chose — herdr's own
	 * symbols, a dot, or the word.
	 *
	 * Lifted out of the sidebar, which was the only place that honoured the
	 * setting. The conversation header showed the status as a word and nothing
	 * else, so the symbols you picked in settings appeared on one screen.
	 *
	 * `live` is false for a pane with no agent in it — a shell. That is not a
	 * status, so it gets the unknown mark rather than being coloured as idle.
	 */
	let {
		status,
		live = true,
		size = 10
	}: { status: string; live?: boolean; size?: number } = $props();

	const key = $derived(live ? status : 'unknown');
</script>

{#if !prefs.value.herdrLook && prefs.value.statusIndicators === 'dot'}
	<span
		class="shrink-0 rounded-full {live ? (STATUS_RAIL[status] ?? 'bg-idle-rail') : 'bg-edge'}"
		style="width:{size * 0.6}px; height:{size * 0.6}px"
		aria-hidden="true"
	></span>
{:else if !prefs.value.herdrLook && prefs.value.statusIndicators === 'symbol'}
	<span
		class="shrink-0 text-center font-mono leading-none {STATUS_INK[key] ?? 'text-faint'}"
		style="width:{size}px; font-size:{size}px"
		aria-hidden="true">{STATUS_SYMBOL[key] ?? '·'}</span
	>
{:else if prefs.value.statusIndicators === 'text'}
	<span
		class="shrink-0 truncate font-mono {STATUS_INK[key] ?? 'text-faint'}"
		style="font-size:{size - 0.5}px"
		aria-hidden="true">{STATUS_WORD[key] ?? 'shell'}</span
	>
{:else}
	<!--
		Herdr's marks (the Herdr look). Working is always the spinning ring in the working colour,
		whichever of dot or symbol you chose, because a still glyph cannot say
		"busy right now". The rest follow the choice: dots are a solid dot for
		done, a hollow ring for idle and a red "!" badge for an agent that needs
		you; symbols keep their shapes. One fixed cell, so titles stay in a column.
	-->
	<span
		class="inline-flex shrink-0 items-center justify-center"
		style="width:{size + 4}px; height:{size + 4}px"
		aria-hidden="true"
	>
		{#if live && status === 'working'}
			<span
				class="inline-block rounded-full border-2 motion-safe:animate-spin"
				style="width:{size + 3}px; height:{size + 3}px;
					border-color: color-mix(in srgb, var(--status-working) 25%, transparent);
					border-top-color: var(--status-working)"
			></span>
		{:else if prefs.value.statusIndicators === 'symbol'}
			<span
				class="text-center font-mono leading-none {STATUS_INK[key] ?? 'text-faint'}"
				style="font-size:{size + 1}px">{STATUS_SYMBOL[key] ?? '·'}</span
			>
		{:else if live && status === 'blocked'}
			<span
				class="flex items-center justify-center rounded-[4px] bg-blocked-bg font-mono font-bold text-blocked-ink"
				style="width:{size + 4}px; height:{size + 4}px; font-size:{size}px; line-height:1">!</span
			>
		{:else if live && status === 'idle'}
			<span
				class="rounded-full border-[1.5px] border-idle-ink"
				style="width:{size * 0.8}px; height:{size * 0.8}px"
			></span>
		{:else}
			<span
				class="rounded-full {live ? (STATUS_RAIL[status] ?? 'bg-idle-rail') : 'bg-edge'}"
				style="width:{size * 0.7}px; height:{size * 0.7}px"
			></span>
		{/if}
	</span>
{/if}
