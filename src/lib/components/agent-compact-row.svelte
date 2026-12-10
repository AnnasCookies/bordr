<script lang="ts">
	import { resolve } from '$app/paths';
	import { agentTitle } from '#lib/grouping.js';
	import { harnessText } from '#lib/theme.js';
	import { prefs } from '#lib/prefs.svelte.js';
	import HarnessMark from './harness-mark.svelte';
	import PreviewText from './preview-text.svelte';
	import StatusMark from './status-mark.svelte';
	import type { ResolvedPathname } from '$app/types';
	import type { AgentSummary } from '#lib/types.js';

	/**
	 * The home list as Herdr draws its own: a line per agent, the harness on the
	 * left and the status on the right, instead of a card. Far more of the fleet
	 * fits on a phone screen. A question waiting on you is still a full card.
	 */
	let {
		agent,
		unread = false,
		preview,
		query = ''
	}: { agent: AgentSummary; unread?: boolean; preview: string; query?: string } = $props();

	const dim = $derived(agent.status === 'idle' || agent.status === 'unknown');
</script>

<a
	href={(resolve('/a/[pane]', { pane: agent.paneId }) + query) as ResolvedPathname}
	class="flex items-start gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-chip/60"
>
	<span
		class="mt-[2px] w-4 shrink-0 text-center font-mono text-[13px] {harnessText(agent.agent)}"
		title={agent.agent}><HarnessMark agent={agent.agent} /></span
	>
	<span class="min-w-0 flex-1">
		<span class="flex items-baseline gap-1.5">
			<span class="min-w-0 truncate text-[14px] font-medium {dim ? 'text-muted' : ''}">
				{agentTitle(agent.title, agent.workspaceLabel, agent.paneId, agent.agent)}
			</span>
			{#if agent.machine}
				<span
					class="shrink-0 rounded bg-chip px-1 font-mono text-[9.5px] text-muted"
					title="Runs on {agent.machine}">{agent.machine}</span
				>
			{/if}
			{#if prefs.value.showTabName && agent.tabLabel}
				<span class="min-w-0 shrink truncate font-mono text-[10.5px] text-faint"
					>{agent.tabLabel}</span
				>
			{/if}
		</span>
		{#if preview}
			<span class="mt-px block truncate font-mono text-[11px] text-muted"
				><PreviewText text={preview} /></span
			>
		{/if}
	</span>
	{#if unread}
		<span class="mt-[7px] h-[7px] w-[7px] shrink-0 rounded-full bg-working" aria-label="unread"
		></span>
	{/if}
	<span class="mt-[4px] flex shrink-0 items-center"><StatusMark status={agent.status} /></span>
</a>
