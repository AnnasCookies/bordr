<script lang="ts">
	import type { Snippet } from 'svelte';
	import { SCALE_MAX, SCALE_MIN, SCALE_STEP } from '#lib/prefs.svelte.js';

	/**
	 * One area's size, as a slider with a live example under it.
	 *
	 * Dragging moves `draft`, so the example and `onlive` follow the finger at
	 * once; letting go calls `onchange`, which is the one that saves. Saving on
	 * every pixel of the drag would write the whole settings object to storage
	 * hundreds of times.
	 */
	let {
		label,
		hint = '',
		value,
		onchange,
		onlive,
		preview
	}: {
		label: string;
		hint?: string;
		value: number;
		onchange: (v: number) => void;
		/** Called while dragging, to show the change in the app itself. */
		onlive?: (v: number) => void;
		/** A picture of the area at this scale, 1 meaning as drawn. */
		preview?: Snippet<[number]>;
	} = $props();

	// Follows the saved value, and can be moved freely while a slider is dragged.
	let draft = $derived(value);

	function move(next: number) {
		draft = next;
		onlive?.(next);
	}
</script>

<div class="px-3.5 py-3">
	<div class="mb-1 flex items-baseline gap-2">
		<span class="flex-1 text-[15px]">{label}</span>
		<span class="font-mono text-[12px] text-muted" aria-hidden="true">{draft}%</span>
		{#if draft !== SCALE_MIN}
			<button
				class="min-h-8 px-1 text-[12px] text-working"
				onclick={() => {
					move(SCALE_MIN);
					onchange(SCALE_MIN);
				}}>Reset</button
			>
		{/if}
	</div>
	<input
		type="range"
		class="h-9 w-full cursor-pointer accent-(--working)"
		min={SCALE_MIN}
		max={SCALE_MAX}
		step={SCALE_STEP}
		value={draft}
		aria-label={label}
		aria-valuetext="{draft} percent"
		oninput={(e) => move(Number(e.currentTarget.value))}
		onchange={(e) => onchange(Number(e.currentTarget.value))}
	/>
	{#if hint}<p class="mt-0.5 text-[12px] text-muted">{hint}</p>{/if}
	{#if preview}
		<div class="mt-2.5 overflow-hidden rounded-xl border border-hairline bg-page p-3">
			{@render preview(draft / 100)}
		</div>
	{/if}
</div>
