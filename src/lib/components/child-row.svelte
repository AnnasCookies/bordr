<script lang="ts">
	import { resolve } from '$app/paths';
	import { familyStatus } from '#lib/grouping.js';
	import { harnessText } from '#lib/theme.js';
	import type { AgentSummary } from '#lib/types.js';
	import HarnessMark from './harness-mark.svelte';
	import StatusMark from './status-mark.svelte';

	/**
	 * An agent that another agent started, as a slim row under its parent's card,
	 * with Herdr's tree line down the side. It is a link to the conversation like
	 * the card is; a sub-agent that is blocked is pinned to the top instead.
	 */
	let { agent, depth, last }: { agent: AgentSummary; depth: number; last: boolean } = $props();
</script>

<a
	href={resolve('/a/[pane]', { pane: agent.paneId })}
	class="tap-r relative flex items-center gap-2 rounded-lg py-1.5 pr-3 transition-colors hover:bg-chip/60"
	style="padding-left:{18 + depth * 16}px"
>
	<span
		class="absolute top-0 w-px bg-edge"
		style="left:{6 + depth * 16}px; height:{last ? '50%' : '100%'}"
		aria-hidden="true"
	></span>
	<span
		class="absolute top-1/2 h-px w-2.5 bg-edge"
		style="left:{6 + depth * 16}px"
		aria-hidden="true"
	></span>
	<span class="w-4 shrink-0 text-center font-mono text-[12px] {harnessText(agent.agent)}"
		><HarnessMark agent={agent.agent} /></span
	>
	<span class="min-w-0 flex-1 truncate text-[13px]">{agent.title || agent.paneId}</span>
	<StatusMark status={familyStatus(agent)} />
</a>
