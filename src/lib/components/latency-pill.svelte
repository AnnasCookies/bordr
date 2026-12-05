<script lang="ts">
	import { resolve } from '$app/paths';
	import { linkLabel } from '#lib/link.js';
	import { linkStore, linkTone } from '#lib/link.svelte.js';

	/**
	 * The round trip to bordr, on the bar of every screen.
	 *
	 * A slow answer on a phone is either bordr or the network, and this says
	 * which: a number in milliseconds, with a green dot when Tailscale has a
	 * direct path and amber when it is going through a relay. Tapping opens
	 * the Connection page with the detail.
	 */
	$effect(() => {
		linkStore.start();
		return () => linkStore.stop();
	});

	const DOT = { good: 'bg-ahead', slow: 'bg-status-working', unknown: 'bg-faint' } as const;
	const tone = $derived(linkTone(linkStore.link));
	const ms = $derived(linkStore.latest);
	const stale = $derived(linkStore.stale);
	const label = $derived(
		`${linkLabel(linkStore.link)}${ms === undefined ? '' : `, ${ms} ms round trip`}${stale ? ', not answering now' : ''}`
	);
</script>

<a
	href={resolve('/settings/connection')}
	class="flex h-7 shrink-0 items-center gap-1 rounded-full border border-hairline px-2 font-mono text-[11px] text-muted"
	title={label}
	aria-label={label}
	data-latency-pill
>
	<span
		class="h-1.5 w-1.5 shrink-0 rounded-full {stale ? DOT.unknown : DOT[tone]}"
		aria-hidden="true"
	></span>
	<span class="tabular-nums {stale ? 'text-faint' : ''}" aria-hidden="true"
		>{ms === undefined ? '…' : `${ms}ms`}</span
	>
</a>
