<script lang="ts">
	import { cachedPanes, recall, remember } from '#lib/last-seen.js';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { showBackArrow, touchPoints } from '#lib/header-chrome.js';
	import Icon from './icon.svelte';
	import { untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import {
		agentTitle,
		compareAgentPriority,
		nestAgents,
		familyStatus,
		nestWorktrees,
		sectionLabel,
		trimFamily,
		spaceHue,
		spaceInitial
	} from '#lib/grouping.js';
	import { agentStore } from '#lib/agents.svelte.js';
	import { prefs, type AgentOrder } from '#lib/prefs.svelte.js';
	import { followPointer } from '#lib/pointer-drag.js';
	import { harnessText, STATUS_INK } from '#lib/theme.js';
	import HarnessMark from './harness-mark.svelte';
	import PreviewText from './preview-text.svelte';
	import { tabName } from '#lib/tab-label.js';
	import StatusMark from './status-mark.svelte';
	import type { MachineStatus, PaneNode, WorkspaceNode } from '#lib/types.js';

	let {
		current = '',
		onnew = () => {},
		onclose,
		onselect,
		home = false,
		backTo
	}: {
		current?: string;
		onnew?: () => void;
		onclose?: () => void;
		/** Select through the conversation page so it can hand focus to the input. */
		onselect?: (paneId: string) => void;
		/** Offer a way back to the agents list. Pointless on the agents list. */
		home?: boolean;
		/** The header's own `backTo` on this screen, so both agree on the arrow. */
		backTo?: '/settings';
	} = $props();

	/**
	 * Whether the header under this drawer draws its back arrow.
	 *
	 * The drawer covers the header, and its ☰ has to sit exactly where the
	 * header's did, or a thumb going back to that corner closes nothing. #30
	 * put the arrow in front of the header's ☰ on touch screens, which moved
	 * it 34px right and onto the drawer's Home link. Asked of the same function
	 * the header asks, so the two cannot disagree.
	 */
	const arrowRoom = $derived(
		showBackArrow(
			prefs.value.backButton,
			touchPoints(),
			page.url.pathname,
			backTo ? resolve(backTo) : resolve('/')
		)
	);

	let workspaces = $state<WorkspaceNode[]>([]);
	let machines = $state<MachineStatus[]>([]);
	/**
	 * Machines herdr knows about that bordr has not been allowed to reach.
	 *
	 * Only ever populated when the reachable list is empty. bordr requires each
	 * host to be named in `BORDR_MACHINES` before it will connect — it has no
	 * login, so inheriting every host you ever typed into a terminal would make
	 * all of them drivable by anyone who reaches the app. That is the right
	 * default and a silent one: the sidebar simply stopped listing machines,
	 * with the reason in a file the app never mentions.
	 */
	let offered = $state<string[]>([]);

	async function load() {
		try {
			const res = await fetch('/api/panes');
			if (!res.ok) return;
			const body = await res.json();
			workspaces = body.workspaces ?? [];
			machines = body.machines ?? [];
			offered = body.offered ?? [];
			remember('panes', { workspaces });
		} catch {
			// A failed poll keeps the last tree rather than blanking it.
		}
	}

	$effect(() => {
		// Last time's tree while the first answer is on its way. In an effect,
		// not the initial state: the server rendered it empty and hydration
		// must find the same.
		// untracked, or each poll result re-runs this effect and restarts the poll.
		if (untrack(() => workspaces.length) === 0) {
			const last = cachedPanes(recall<unknown>('panes'));
			if (last) workspaces = last.workspaces;
		}
		void load();
		// The tree changes when panes open and close, far less often than a
		// status flips — a slow beat is plenty and costs one call.
		const timer = setInterval(() => void load(), 5000);
		return () => clearInterval(timer);
	});

	/**
	 * What each pane is actually doing, from the live agent list.
	 *
	 * `/api/panes` is the SHAPE of the session — machines, workspaces, tabs —
	 * and says nothing about the work. The preview, the branch and the drift
	 * all arrive over SSE on the agents list, which is already running, so
	 * joining the two here costs no request and no poll of its own.
	 *
	 * The store is reference-counted, so holding it from the tree is safe
	 * wherever the tree is mounted — including settings, where nothing else
	 * would have started it.
	 */
	$effect(() => {
		agentStore.start();
		return () => agentStore.stop();
	});

	const live = $derived(new Map(agentStore.agents.map((a) => [a.paneId, a])));

	/** Every pane, flattened, with the workspace and tab it came from. */
	interface Row extends PaneNode {
		workspaceLabel: string;
		tabLabel: string;
		machine: string;
	}

	const allPanes = $derived<Row[]>(
		workspaces.flatMap((w) =>
			w.tabs.flatMap((t) =>
				t.panes.map((p) => ({
					...p,
					workspaceLabel: w.label || w.workspaceId,
					// A default tab is labelled with its own number, which tells
					// you nothing the pane address has not already told you.
					tabLabel: /^\d+$/.test(tabName(t.label)) ? '' : tabName(t.label),
					machine: w.machine
				}))
			)
		)
	);

	/** The workspace the open pane belongs to, so the list can mark it. */
	const currentWorkspace = $derived(allPanes.find((p) => p.paneId === current)?.workspaceId ?? '');

	/**
	 * Herdr's two Agents-panel orders, with sub-agents under their parent.
	 *
	 * Grouped leaves the tree alone: workspace, then tab, then pane layout.
	 * Priority is Herdr's attention queue, using the live SSE state so a blocked
	 * or finished agent moves at once rather than on the five-second tree poll.
	 * A family sorts by its most urgent member, and a sub-agent is never `done`:
	 * it reports to its parent, and the parent's done is the news.
	 *
	 * Panes carry no parent on the TUI backend, so there every family is one row.
	 */
	const families = $derived.by(() => {
		// Flat: an agent's helpers sit at the top with everyone else, not under it.
		const panes =
			prefs.value.treeKids === 'flat'
				? allPanes.map((p) => ({ ...p, parentPaneId: undefined }))
				: allPanes;
		const rank = (pane: Row) => ({
			status: familyStatus({
				status: (live.get(pane.paneId) ?? pane).status,
				parentPaneId: pane.parentPaneId
			}),
			seq: live.get(pane.paneId)?.seq ?? 0,
			since: agentStore.changedAt[pane.paneId] ?? 0
		});
		const made =
			prefs.value.agentOrder === 'grouped'
				? nestAgents(panes)
				: nestAgents(panes, (a, b) => compareAgentPriority(rank(a), rank(b)));
		// What each family shows below its root. The root's urgency still decides
		// where it sorts, so a parent with hidden helpers still rises for them.
		const { treeKids, showShells } = prefs.value;
		return made.map((f) => ({
			...f,
			members: trimFamily(
				f.members,
				(m) => treeKids !== 'hidden' && (showShells || m.pane.hasAgent)
			)
		}));
	});

	/** Consecutive families under one header: a status in priority order, a space in grouped. */
	const sections = $derived.by(() => {
		const byPriority = prefs.value.agentOrder === 'priority';
		const out: { key: string; label: string; status?: string; families: typeof families }[] = [];
		for (const family of families) {
			const pane = byPriority ? family.urgent : family.root;
			const key = byPriority
				? familyStatus({
						status: live.get(pane.paneId)?.status ?? pane.status,
						parentPaneId: pane.parentPaneId
					})
				: `${pane.machine}/${pane.workspaceId}`;
			const label = byPriority
				? sectionLabel(key, prefs.value.herdrLook ? 'herdr' : 'bordr')
				: `${pane.machine ? `${pane.machine} · ` : ''}${pane.workspaceLabel}`;
			const last = out.at(-1);
			if (last?.key === key) last.families.push(family);
			else out.push({ key, label, status: byPriority ? key : undefined, families: [family] });
		}
		return out;
	});

	/** Sections and parents the user has folded. Open is the default, so a set of keys. */
	const foldedSections = new SvelteSet<string>();
	const foldedKids = new SvelteSet<string>();

	function fold(set: SvelteSet<string>, key: string) {
		if (!set.delete(key)) set.add(key);
	}

	function toggleAgentOrder() {
		const next: AgentOrder = prefs.value.agentOrder === 'priority' ? 'grouped' : 'priority';
		prefs.set('agentOrder', next);
	}

	/**
	 * The machines section: one collapsible group per machine, this host first.
	 *
	 * A machine that is connecting or unreachable still gets its group, so it
	 * keeps its place in the list and says what it is doing — it used to drop
	 * out of the tree entirely and reappear at the bottom as a stray row.
	 */
	interface MachineGroup {
		key: string;
		label: string;
		state: MachineStatus['state'] | 'local' | 'remembered';
		error: string;
		workspaces: WorkspaceNode[];
	}

	const groups = $derived.by((): MachineGroup[] => {
		const local: MachineGroup = {
			key: '',
			label: 'This computer',
			state: 'local',
			error: '',
			workspaces: workspaces.filter((w) => !w.machine)
		};
		// Cached workspace names restore navigation, never machine addresses or
		// stale reachability. Only a live response can supply connection state.
		const labels = new Set([
			...machines.map((m) => m.machine.label),
			...workspaces.map((w) => w.machine).filter(Boolean)
		]);
		const remote = [...labels].map((label): MachineGroup => {
			const machine = machines.find((m) => m.machine.label === label);
			return {
				key: label,
				label,
				state: machine?.state ?? 'remembered',
				error: machine?.error ?? '',
				workspaces: workspaces.filter((w) => w.machine === label)
			};
		});
		return [local, ...remote.sort((a, b) => a.label.localeCompare(b.label))];
	});

	/** Groups the user has folded away. Collapsed is the exception, so a set of keys. */
	const collapsed = new SvelteSet<string>();

	function toggle(key: string) {
		if (!collapsed.delete(key)) collapsed.add(key);
	}

	function counts(workspace: WorkspaceNode) {
		const panes = workspace.tabs.flatMap((t) => t.panes);
		return {
			agents: panes.filter((p) => p.hasAgent).length,
			blocked: panes.filter((p) => p.status === 'blocked').length
		};
	}

	/**
	 * Where a workspace row goes: its first agent, or its first pane. Opening
	 * a shell when the workspace has an agent in it is the wrong landing.
	 */
	function workspaceTarget(workspace: WorkspaceNode): string {
		const panes = workspace.tabs.flatMap((t) => t.panes);
		return (panes.find((p) => p.hasAgent) ?? panes[0])?.paneId ?? '';
	}

	/**
	 * The divider between the sections.
	 *
	 * Pointer events rather than mouse ones, so a finger drags it too, and
	 * capture so the drag survives the pointer leaving the 6px handle. The
	 * fraction is clamped in prefs on the way in and out, so neither section
	 * can be dragged to nothing.
	 */
	let shell = $state<HTMLElement | undefined>();
	/** Live fraction while dragging; null when the pref is in charge. */
	let dragSplit = $state<number | null>(null);
	const split = $derived(dragSplit ?? prefs.value.sidebarSplit);

	const clamp = (fraction: number) => Math.min(Math.max(fraction, 0.15), 0.75);

	/**
	 * Three things this has to get right, and it used to get none of them.
	 *
	 * `touch-action: none` on the handle, in CSS. `preventDefault()` on
	 * pointerdown does NOT stop a touch from scrolling — the browser decides
	 * that before the listener runs — so a finger on the handle scrolled the
	 * lists instead of resizing them.
	 *
	 * `pointercancel`, which is what fires when the browser takes the gesture
	 * over for a scroll. Listening only for `pointerup` meant the move handler
	 * stayed bound to the window for the life of the page: every later scroll,
	 * anywhere, resized the sidebar. That is the half of this that felt
	 * haunted rather than merely broken.
	 *
	 * And the fraction is held locally while dragging. `prefs.set` serialises
	 * the whole preferences object into localStorage, synchronously, and it
	 * was doing that on every pointermove.
	 *
	 * The listeners live in followPointer, shared with the sidebar's own
	 * edge, which had copied the old version of this and all three bugs.
	 */
	function startDrag(event: PointerEvent, handle: HTMLElement) {
		const host = shell;
		if (!host) return;
		event.preventDefault();
		const box = host.getBoundingClientRect();

		followPointer(handle, event.pointerId, {
			move: (at) => {
				dragSplit = clamp((at.clientY - box.top) / box.height);
			},
			end: () => {
				if (dragSplit !== null) prefs.set('sidebarSplit', dragSplit);
				dragSplit = null;
			}
		});
	}

	function paneHref(paneId: string) {
		return resolve('/a/[pane]', { pane: paneId });
	}

	/**
	 * Keep a real link for open-in-new-tab and assistive tech. A plain click or
	 * keyboard Enter is handed to the owning conversation page, which can focus
	 * the destination composer after navigation. Modified clicks stay native.
	 */
	function select(event: MouseEvent, paneId: string) {
		if (!onselect || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
		event.preventDefault();
		onselect(paneId);
	}
</script>

<!--
	The status indicator, in whichever form the setting asks for — the same
	choice herdr offers as `status_indicators`.

	A dot is the quietest and reads as a colour; a symbol adds a shape, so the
	list still sorts itself for anyone who does not separate red from green;
	the word is the most explicit and the widest. All three carry the same
	colour, and all three are one fixed-width cell so the titles beside them
	stay in a column whichever is on.
-->
{#snippet indicator(status: string, live: boolean)}
	<StatusMark {status} {live} />
{/snippet}

<nav
	bind:this={shell}
	class="flex h-full flex-col border-r border-hairline bg-card"
	aria-label="Session"
>
	<!--
		Only as a drawer, where `onclose` is passed. The desktop sidebar is always
		there and has the header's own mark to go home with, so a row of buttons
		above it would be two controls for one job.

		Tapping the exposed screen already closes the drawer, but that is a target
		you have to know about: it is unlabelled, invisible to a screen reader as
		anything but "Close the session list", and not reachable by keyboard in
		any obvious order. An explicit button is the accessible way out.
	-->
	{#if onclose}
		<!--
			The header's top padding, safe-area inset included. The drawer is pinned
			to the top of the screen, so in an installed app it started under the
			status bar while the header's ☰ sat below it: the same corner in x, a
			status bar apart in y.
		-->
		<div
			class="zm-header flex shrink-0 items-center gap-2 border-b border-hairline px-2 pt-[max(0.625rem,env(safe-area-inset-top))] pb-1.5"
		>
			<!--
				The same ☰, in the same corner, on every screen. The drawer covers
				the header, so the glyph that opened it has to be the glyph that
				closes it — a ✕ there reads as a different control, and anything
				that navigates there takes you somewhere you did not ask to go.

				Where the header draws its back arrow, a blank of the same width
				goes first. Header: 8px padding, 32px arrow, 2px gap, then a 40px ☰
				centred at 62px. Here: 8px padding, 32px blank, then a 44px ☰, also
				centred at 62px. The blank is inert: under a thumb aimed at the
				arrow, nothing happens rather than a navigation.
			-->
			<span class="flex shrink-0">
				{#if arrowRoom}<span class="w-8 shrink-0" aria-hidden="true"></span>{/if}
				<button
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted"
					aria-label="Close the session list"
					aria-expanded="true"
					onclick={onclose}>☰</button
				>
			</span>
			{#if home && prefs.value.drawerHome !== 'off'}
				<!--
					The drawer covers the header, so the mark up there — which is already
					a link to the agents list — cannot be reached while this is open.
					This stands in for it, and defaults to being the same mark so the two
					read as one control rather than two ways home.
				-->
				<a
					href={resolve('/')}
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted"
					aria-label="Home — all agents"
					onclick={onclose}
				>
					{#if prefs.value.drawerHome === 'mark'}
						<img src="/collie.svg" alt="" class="h-7 w-7" style="image-rendering: pixelated" />
					{:else}
						<Icon name="home" size={20} />
					{/if}
				</a>
			{/if}
		</div>
	{/if}

	<!--
		Machines on top, agents underneath — herdr's own shape. The top section
		chooses what the bottom one is about, which is what stops them being two
		views of the same list.
	-->
	<div
		class="flex min-h-0 flex-col {prefs.value.treeShow === 'spaces' ? 'flex-1' : ''}"
		style={prefs.value.treeShow === 'both'
			? `height: ${split * 100}%; flex: none`
			: prefs.value.treeShow === 'agents'
				? 'order: 2; flex: none'
				: undefined}
	>
		{#if prefs.value.treeShow !== 'agents'}
			<div class="zm-menu min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
				<p class="px-2 py-0.5 font-mono text-[10px] tracking-[0.08em] text-faint uppercase">
					spaces
				</p>

				{#each groups as group (group.key)}
					{@const folded = collapsed.has(group.key)}
					<button
						type="button"
						class="flex w-full items-center gap-1.5 px-2 py-1 text-left transition-colors hover:bg-chip/60"
						aria-expanded={!folded}
						onclick={() => toggle(group.key)}
					>
						<span class="w-2 shrink-0 font-mono text-[9px] text-faint" aria-hidden="true"
							>{folded ? '▶' : '▼'}</span
						>
						<span
							class="size-1.5 shrink-0 rounded-full {group.state === 'local' ||
							group.state === 'connected'
								? 'bg-done'
								: 'bg-edge'}"
							aria-hidden="true"
						></span>
						<span class="min-w-0 flex-1 truncate text-[11px] text-muted">{group.label}</span>
						{#if group.state === 'unreachable'}
							<span class="shrink-0 font-mono text-[10px] text-faint" title={group.error}
								>no answer</span
							>
						{:else if group.state === 'connecting'}
							<span class="shrink-0 font-mono text-[10px] text-faint">connecting…</span>
						{:else if group.state === 'remembered'}
							<span class="shrink-0 font-mono text-[10px] text-faint">last seen</span>
						{:else}
							<span class="shrink-0 font-mono text-[10px] text-faint"
								>{group.workspaces.length}</span
							>
						{/if}
					</button>

					{#if !folded}
						{#each nestWorktrees(group.workspaces) as row (row.kind === 'repo' ? `repo:${row.key}` : row.workspace.workspaceId)}
							{#if row.kind === 'repo'}
								<p class="truncate py-1 pr-2 pl-4 font-mono text-[11px] text-muted">{row.name}</p>
							{:else}
								{@const workspace = row.workspace}
								{@const c = counts(workspace)}
								{@const name = workspace.label || workspace.workspaceId}
								{@const target = workspaceTarget(workspace)}
								<a
									href={paneHref(target)}
									onclick={(event) => select(event, target)}
									class="flex w-full items-center gap-2 border-l-2 py-1 pr-2 {row.nested
										? 'pl-7'
										: 'pl-2.5'} transition-colors hover:bg-chip/60 {workspace.workspaceId ===
									currentWorkspace
										? 'border-l-working bg-chip'
										: 'border-l-transparent'}"
									aria-current={workspace.workspaceId === currentWorkspace ? 'true' : undefined}
								>
									<!--
									Herdr's avatar: a coloured square with the space's first letter, the
									same colour every time. A worktree under its repo gets the branch mark
									instead, so the two kinds read apart at a glance.
								-->
									{#if row.nested && workspace.worktree?.linked}
										<span
											class="w-5 shrink-0 text-center font-mono text-[12px] text-faint"
											title="worktree of {workspace.worktree.repoName}"
											aria-hidden="true">⑂</span
										>
									{:else if prefs.value.herdrLook}
										<span
											class="flex size-5 shrink-0 items-center justify-center rounded-md text-[11px] font-semibold text-white"
											style="background: hsl({spaceHue(name)} 45% 38%)"
											aria-hidden="true">{spaceInitial(name)}</span
										>
									{:else}
										{@render indicator(c.blocked > 0 ? 'blocked' : 'idle', true)}
									{/if}
									<span class="flex min-w-0 flex-1 items-baseline gap-1.5">
										<span class="truncate text-[12.5px]">{name}</span>
										<!--
										Herdr says the branch only where it is news: a worktree's, or any
										that is not the default. A column of "main" says nothing.
									-->
										{#if workspace.branch && prefs.value.showBranches && (row.nested || !/^(main|master)$/.test(workspace.branch))}
											<span class="min-w-0 shrink truncate font-mono text-[10px] text-faint"
												>{workspace.branch}</span
											>
										{/if}
									</span>
									{#if workspace.ahead}<span class="shrink-0 font-mono text-[10px] text-ahead"
											>&uarr;{workspace.ahead}</span
										>{/if}
									{#if workspace.behind}<span class="shrink-0 font-mono text-[10px] text-behind"
											>&darr;{workspace.behind}</span
										>{/if}
									{#if prefs.value.herdrLook && c.blocked > 0}{@render indicator(
											'blocked',
											true
										)}{/if}
								</a>
							{/if}
						{/each}
					{/if}
				{/each}
			</div>

			{#if offered.length > 0}
				<!--
				Names the hosts and names the fix. "Where are my other machines" is a
				real question and the honest answer is short.
			-->
				<p class="shrink-0 border-t border-hairline px-2 py-1.5 text-[10.5px] text-muted">
					{offered.join(', ')} configured in herdr, not reachable from here.
					<span class="text-faint"
						>bordr only inherits herdr's machines while it is bound to loopback or a tailnet. Name {offered.length ===
						1
							? 'it'
							: 'them'} in <span class="font-mono">BORDR_MACHINES</span> to reach {offered.length ===
						1
							? 'it'
							: 'them'} anyway.</span
					>
				</p>
			{/if}
		{/if}

		<!-- herdr keeps new and menu at the foot of its machines pane, not in a title bar. -->
		<div class="zm-menu flex shrink-0 items-center gap-1 border-t border-hairline px-2 py-1">
			<button
				class="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-edge px-2 py-1.5 font-mono text-[10.5px] text-working transition-colors hover:bg-chip"
				onclick={onnew}><Icon name="plus" size={13} /> new</button
			>
			<!--
				flex-1 on both, so the pair splits the row evenly rather than one
				sizing to its own text and leaving the other to take the rest.
			-->
			<a
				href={resolve('/settings')}
				class="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-edge px-2 py-1.5 font-mono text-[10.5px] text-muted transition-colors hover:bg-chip"
				><Icon name="settings" size={14} /> settings</a
			>
		</div>
	</div>

	<!--
		The handle between the sections.

		A button rather than a `role="separator"`: a focusable separator with
		aria-valuenow is the correct window-splitter pattern, but svelte-check
		treats every separator as decorative and warns either way. A button is
		announced as the control it is, keeps the keyboard, and leaves the
		build clean — the value is in the label instead of aria-valuenow.
	-->
	{#if prefs.value.treeShow === 'both'}
		<button
			type="button"
			aria-label="Resize the machines section, currently {Math.round(
				split * 100
			)}% — arrow keys adjust"
			class="group relative h-1.5 w-full shrink-0 cursor-row-resize touch-none border-y border-hairline bg-card before:absolute before:inset-x-0 before:-inset-y-2 before:content-['']"
			onpointerdown={(e) => startDrag(e, e.currentTarget)}
			onkeydown={(e) => {
				// Keyboard-resizable too, in 5% steps.
				if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
				e.preventDefault();
				const next = prefs.value.sidebarSplit + (e.key === 'ArrowDown' ? 0.05 : -0.05);
				prefs.set('sidebarSplit', Math.min(Math.max(next, 0.15), 0.75));
			}}
		>
			<span
				class="pointer-events-none absolute inset-x-0 top-1/2 mx-auto h-[2px] w-8 -translate-y-1/2 rounded-full bg-edge group-hover:bg-working"
			></span>
		</button>
	{/if}

	{#if prefs.value.treeShow !== 'spaces'}
		<div data-agent-list class="zm-menu min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
			<div class="flex items-center gap-1 px-2 py-0.5">
				<span class="flex-1 font-mono text-[10px] tracking-[0.08em] text-faint uppercase"
					>agents</span
				>
				<!-- Herdr uses the label itself as the toggle: it names the current mode. -->
				<button
					type="button"
					class="rounded-md bg-chip px-2 py-0.5 font-mono text-[10px] text-muted transition-colors hover:bg-edge hover:text-ink"
					aria-label="Agent order: {prefs.value.agentOrder}. Switch to {prefs.value.agentOrder ===
					'priority'
						? 'grouped'
						: 'priority'}"
					title={prefs.value.agentOrder === 'priority'
						? 'Attention queue: blocked, done, working, idle, unknown'
						: 'Workspace, tab and pane order'}
					onclick={toggleAgentOrder}>{prefs.value.agentOrder}</button
				>
			</div>

			{#if families.length === 0}
				<p class="px-2 py-2 text-[12px] text-muted">Nothing here.</p>
			{/if}

			{#each sections as section (section.key)}
				{@const closed = foldedSections.has(section.key)}
				<!-- Herdr's section header: the name, how many families, and a fold. -->
				<button
					type="button"
					class="flex w-full items-center gap-1.5 px-2 pt-2 pb-0.5 text-left text-[11px] text-muted hover:text-ink"
					aria-expanded={!closed}
					onclick={() => fold(foldedSections, section.key)}
				>
					<span class="w-2 shrink-0 font-mono text-[9px] text-faint" aria-hidden="true"
						>{closed ? '▶' : '▼'}</span
					>
					<!-- Herdr colours the name by its status and leaves the count dim. -->
					<span
						class="min-w-0 truncate font-medium {section.status
							? (STATUS_INK[section.status] ?? '')
							: ''}">{section.label}</span
					>
					<span class="shrink-0 font-mono text-[10px] text-faint">{section.families.length}</span>
				</button>

				{#if !closed}
					{#each section.families as family (family.root.paneId)}
						{@const hidden = foldedKids.has(family.root.paneId)}
						{#each family.members as member (member.pane.paneId)}
							{@const pane = member.pane}
							{#if !hidden || member.depth === 0}
								{@const info = live.get(pane.paneId)}
								{@const status = info?.status ?? pane.status}
								{@const child = member.depth > 0}
								<div
									class="relative flex items-start border-l-2 transition-colors hover:bg-chip/60 {pane.paneId ===
									current
										? 'border-l-working bg-chip'
										: 'border-l-transparent'}"
								>
									{#if child}
										<!-- Herdr's tree line: down from the parent, then across to the row. -->
										<span
											class="absolute top-0 w-px bg-edge"
											style="left:{6 + member.depth * 14}px; height:{member.last ? '50%' : '100%'}"
											aria-hidden="true"
										></span>
										<span
											class="absolute top-1/2 h-px w-2 bg-edge"
											style="left:{6 + member.depth * 14}px"
											aria-hidden="true"
										></span>
									{/if}
									<a
										href={paneHref(pane.paneId)}
										onclick={(event) => select(event, pane.paneId)}
										class="flex min-w-0 flex-1 items-start gap-2 py-1 pr-1 {child ? '' : 'pl-1.5'}"
										style={child ? `padding-left:${22 + member.depth * 14}px` : undefined}
										aria-current={pane.paneId === current ? 'page' : undefined}
									>
										<span
											class="mt-[2px] w-4 shrink-0 text-center font-mono text-[12px] {harnessText(
												pane.agent
											)}"
											title={pane.hasAgent ? pane.agent : 'shell'}
											aria-label={pane.hasAgent ? pane.agent : 'shell'}
											>{#if pane.hasAgent}<HarnessMark agent={pane.agent} />{:else}&gt;_{/if}</span
										>
										<span class="min-w-0 flex-1">
											<span class="flex items-baseline gap-1.5">
												<!--
												A root says which space it is in, as Herdr's does; what it started
												says its own name (`hc run --name`), since the space is the same.
											-->
												<span
													class="truncate text-[12.5px] {child
														? 'min-w-0'
														: 'max-w-[70%] shrink-0'}"
													>{child
														? pane.name ||
															(pane.hasAgent
																? agentTitle(
																		pane.title,
																		pane.workspaceLabel,
																		pane.paneId,
																		pane.agent
																	)
																: pane.title || 'shell')
														: `${pane.machine ? `${pane.machine} · ` : ''}${agentTitle('', pane.workspaceLabel, pane.paneId, pane.agent)}`}</span
												>
												{#if !child && prefs.value.showTabName && pane.tabLabel}
													<span class="min-w-0 shrink truncate font-mono text-[10px] text-faint"
														>{pane.tabLabel}</span
													>
												{/if}
											</span>
											{#if info?.preview && prefs.value.treeDetail === 'normal'}
												<!-- What it is doing, which the tree could not say. -->
												<span class="mt-px block truncate text-[10.5px] text-muted"
													><PreviewText text={info.preview} /></span
												>
											{/if}
										</span>
										<span class="mt-[6px] flex shrink-0 items-center"
											>{@render indicator(status, pane.hasAgent)}</span
										>
									</a>
									{#if member.kids > 0}
										<button
											type="button"
											class="mt-px h-6 w-6 shrink-0 font-mono text-[9px] text-faint hover:text-ink"
											aria-expanded={!hidden}
											aria-label="{hidden ? 'Show' : 'Hide'} {member.kids} started by this agent"
											onclick={() => fold(foldedKids, pane.paneId)}>{hidden ? '▶' : '▼'}</button
										>
									{/if}
								</div>
							{/if}
						{/each}
					{/each}
				{/if}
			{/each}
		</div>
	{/if}

	<p class="border-t border-hairline px-2 py-1 font-mono text-[10px] text-faint">
		{allPanes.length} panes · {workspaces.length} workspaces
	</p>
</nav>
