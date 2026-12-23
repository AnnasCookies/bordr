<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { ResolvedPathname } from '$app/types';
	import { page } from '$app/state';
	import { agentStore } from '#lib/agents.svelte.js';
	import { replacesHistory } from '#lib/back.js';
	import { prefs } from '#lib/prefs.svelte.js';
	import { find, findable } from '#lib/find.js';
	import { panesStore } from '#lib/panes.svelte.js';
	import { harnessText } from '#lib/theme.js';
	import Icon from './icon.svelte';
	import StatusMark from './status-mark.svelte';

	/**
	 * Jump to a space, agent or terminal by name. See `find.ts` for what it
	 * looks at; the words inside conversations are the last row's link.
	 */
	let {
		label,
		onpick,
		query = ''
	}: {
		/** Two of these can be on screen (drawer over the home list), so each names itself. */
		label: string;
		/** Select through the owning page, as the tree's rows do. */
		onpick?: (paneId: string) => void;
		/** Carried onto a result's link, as the home rows carry a pending share. */
		query?: string;
	} = $props();

	let q = $state('');
	let used = $state(false);
	/** Shut when focus leaves the box: a phone has no Escape to close it with. */
	let open = $state(false);

	// Held only once the box is used: the home list on a phone has no other
	// reader of /api/panes, and an idle box must not add a five-second poll.
	$effect(() => {
		if (!used) return;
		// Both hosts already hold the agent stream; starting it again reconnects it.
		panesStore.start();
		return () => panesStore.stop();
	});

	const term = $derived(q.trim());
	const rows = $derived(
		term ? find(findable(panesStore.value?.workspaces ?? [], agentStore.agents), term) : []
	);
	const href = (paneId: string) =>
		(resolve('/a/[pane]', { pane: paneId }) + query) as ResolvedPathname;

	/**
	 * Not during the click: emptying the box unmounts the link before SvelteKit
	 * has read `data-sveltekit-replacestate` above it, and the move is pushed.
	 */
	function clearAfterClick() {
		setTimeout(() => (q = ''));
	}

	/** Modified clicks stay native, so a result still opens in a new tab. */
	function pick(event: MouseEvent, paneId: string) {
		if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
		if (!onpick) return clearAfterClick();
		event.preventDefault();
		q = '';
		onpick(paneId);
	}

	function onkeydown(event: KeyboardEvent) {
		// The Enter or Escape that ends an IME composition belongs to the IME.
		if (event.isComposing) return;
		if (event.key === 'Escape') q = '';
		if (event.key !== 'Enter' || !rows[0]) return;
		event.preventDefault();
		const paneId = rows[0].paneId;
		q = '';
		if (onpick) onpick(paneId);
		// As a clicked result does, through the layout's replace-history root.
		else
			void goto(href(paneId), {
				replace: replacesHistory(prefs.value.backTo, page.url.pathname)
			});
	}
</script>

<div
	class="relative"
	onfocusin={() => (open = true)}
	onfocusout={(event) => {
		if (!event.currentTarget.contains(event.relatedTarget as Node | null)) open = false;
	}}
>
	<label
		class="flex items-center gap-2 rounded-lg border border-edge bg-card px-2.5 py-1.5 text-muted focus-within:border-working"
	>
		<Icon name="search" size={14} />
		<input
			type="search"
			bind:value={q}
			onfocus={() => (used = true)}
			{onkeydown}
			aria-label={label}
			placeholder="Find a space, agent or terminal"
			autocomplete="off"
			spellcheck="false"
			enterkeyhint="go"
			class="min-w-0 flex-1 bg-transparent text-[16px] text-ink outline-none placeholder:text-faint lg:text-[13px]"
		/>
	</label>
	{#if term && open}
		<!-- Rows keep focus in the input on mousedown, or the list would shut before the click. -->
		<ul
			class="absolute inset-x-0 top-full z-30 mt-1 max-h-[60dvh] overflow-y-auto overscroll-contain rounded-lg border border-edge bg-card py-1 shadow-xl"
		>
			{#each rows as row (row.kind + row.paneId)}
				<li>
					<a
						href={href(row.paneId)}
						onmousedown={(event) => event.preventDefault()}
						onclick={(event) => pick(event, row.paneId)}
						class="flex items-center gap-2 px-2.5 py-1.5 transition-colors hover:bg-chip/60"
					>
						<StatusMark status={row.status} live={row.kind !== 'terminal'} />
						<span class="min-w-0 flex-1">
							<span class="block truncate text-[13px] text-ink">{row.title}</span>
							<span class="block truncate font-mono text-[10.5px] text-faint">
								<span class={harnessText(row.agent)}>{row.agent || row.kind}</span>{#if row.where}
									· {row.where}{/if}
							</span>
						</span>
					</a>
				</li>
			{:else}
				<li class="px-2.5 py-2 text-[12px] text-muted" role="status">
					{panesStore.value ? 'Nothing by that name.' : 'Loading…'}
				</li>
			{/each}
			<!-- /search wants two characters; one would land on an empty page. -->
			{#if term.length >= 2}
				<li class="border-t border-hairline">
					<a
						href="{resolve('/search')}?q={encodeURIComponent(term)}"
						onmousedown={(event) => event.preventDefault()}
						onclick={clearAfterClick}
						class="block truncate px-2.5 py-1.5 text-[12px] text-muted transition-colors hover:bg-chip/60"
					>
						Search inside conversations for “{term}”
					</a>
				</li>
			{/if}
		</ul>
	{/if}
</div>
