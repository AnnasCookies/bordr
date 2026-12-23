<script lang="ts">
	import { panesStore } from '#lib/panes.svelte.js';
	import { onMount, tick, untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { goto, invalidateAll } from '$app/navigation';
	import { navigating, page } from '$app/state';
	import { resolve } from '$app/paths';
	import { agentStore } from '#lib/agents.svelte.js';
	import { mergeResults } from '#lib/dictation.js';
	import { shrinkImage } from '#lib/shrink-image.js';
	import { splitLayoutFingerprint } from '#lib/layout-fingerprint.js';
	import { tabViewport } from '#lib/tab-viewport.js';

	/** The upload route's per-file cap (`#lib/server/attachments`), which the page cannot import. */
	const MAX_ATTACH_BYTES = 15 * 1024 * 1024;
	import { prefs } from '#lib/prefs.svelte.js';
	import { activeMachine, agentTitle, collapseHome, flatOrder } from '#lib/grouping.js';
	import {
		shownChecked,
		drainTicks,
		tickHolds,
		tickKey,
		withoutTick,
		withTick,
		type QueuedTick,
		type PendingTicks
	} from '#lib/optimistic-ticks.js';
	import {
		decideSwipe,
		dragTarget,
		inEdgeZone,
		inHorizontalScroller,
		neighbourPane,
		swipeNavigationDelta
	} from '#lib/swipe.js';
	import {
		CHECK_INK,
		CHECK_MARK,
		harnessBorder,
		harnessBubble,
		harnessHex,
		harnessText,
		PULL_INK,
		STATUS_INK
	} from '#lib/theme.js';
	import { ansiToHtml } from '#lib/ansi.js';
	import { termGrid } from '#lib/term-grid.js';
	import { throttleTrailing } from '#lib/throttle.js';
	import { oneAtATime } from '#lib/one-at-a-time.js';
	import { createSessionDraftStore, type SessionDraftStore } from '#lib/session-draft.js';
	import { rankCommands, slashCommandName, type SlashCommand } from '#lib/commands.js';
	import { bubbleInk, DEFAULT_FILL, DEFAULT_USER } from '#lib/bubble-colour.js';
	import {
		messageSegments,
		hasTodoPlan,
		onlyThinking,
		todoPlanForBlock,
		proseBlocks,
		workBlocks,
		type MessageSegment
	} from '#lib/message-segments.js';
	import HarnessMark from '#lib/components/harness-mark.svelte';
	import StatusMark from '#lib/components/status-mark.svelte';
	import Bubble from '#lib/components/bubble.svelte';
	import AppHeader from '#lib/components/app-header.svelte';
	import PaneTerminal, { type TerminalAnswerTarget } from '#lib/components/pane-terminal.svelte';
	import PaneScreen from '#lib/components/pane-screen.svelte';
	import PaneSplit from '#lib/components/pane-split.svelte';
	import Icon from '#lib/components/icon.svelte';
	import MessageBlocks from '#lib/components/message-blocks.svelte';
	import SessionTree from '#lib/components/session-tree.svelte';
	import SidebarResizer from '#lib/components/sidebar-resizer.svelte';
	import { DEFAULT_SIDEBAR } from '#lib/sidebar.js';
	import WorkspaceTabs from '#lib/components/workspace-tabs.svelte';
	import StatusBlock from '#lib/components/status-block.svelte';
	import NewAgentSheet from '#lib/components/new-agent-sheet.svelte';
	import ControlSheet from '#lib/components/control-sheet.svelte';
	import type { ControlTarget } from '#lib/components/control-sheet.svelte';
	import ResourceContextMenu from '#lib/components/resource-context-menu.svelte';
	import type { ResourceAction } from '#lib/components/resource-context-menu.svelte';
	import WorktreeSheet from '#lib/components/worktree-sheet.svelte';
	import SubagentSheet from '#lib/components/subagent-sheet.svelte';
	import Spinner from '#lib/components/spinner.svelte';
	import BubbleMeta from '#lib/components/bubble-meta.svelte';
	import { track } from '#lib/pending.svelte.js';
	import { holdReload } from '#lib/reload-guard.svelte.js';
	import { nextFollowing } from '#lib/follow.js';
	import { onMachine, swipeSequence } from '#lib/swipe-order.js';
	import { glideDuration, glidePosition } from '#lib/glide.js';
	import { reduceMotion } from '#lib/motion.js';
	import { showChrome, touchPoints } from '#lib/header-chrome.js';
	import { screen as layout, watchWide } from '#lib/wide.svelte.js';
	import { afterClose } from '#lib/after-close.js';
	import { answerHeld, cardHeld, echoesAnswer, heldKey, holdsAnswer } from './answer-echo';
	import { glideInterrupted } from './glide-interrupt';
	import {
		keepPending,
		receivedAt,
		restorePending,
		seenIn,
		transcriptPrompts,
		type PendingSend
	} from '#lib/pending-sends.js';
	import { uniqueKeys } from '#lib/row-keys.js';
	import { queueVerdict } from '#lib/queue.js';
	import { pickerShortcut, pickerIdentity } from '#lib/picker-shortcut.js';
	import { clientTrace } from '#lib/trace.js';
	import { parseModelLine } from '#lib/model-line.js';
	import { shortModel } from '#lib/short-model.js';
	import type { Block } from '#lib/server/transcript/types.js';
	import type { AgentStatus, SplitNode, WorkspaceNode } from '#lib/types.js';
	let { data } = $props();
	const detail = $derived(data.detail);

	const TAIL = 80;

	/**
	 * Tool calls and results. Starts from the persisted preference so the choice
	 * survives leaving the conversation — it used to reset on every open.
	 * Thinking has its own setting and does not follow this quick control.
	 */
	let showTools = $state(prefs.value.showWork);
	/** The ＋ in the desktop tree opens the same sheet the agents list uses. */
	let showNewAgent = $state(false);
	/** The sub-agent being read, if any. */
	let openSub = $state<string | null>(null);
	/** The session tree as a drawer, on a phone. */
	let treeOpen = $state(false);

	/**
	 * Hold the page still while the drawer is over it.
	 *
	 * The drawer is `fixed inset-0` and scrolls nothing itself, so a drag
	 * anywhere on it scrolled the transcript underneath. On a phone that also
	 * collapses and expands the browser's own chrome, which changes the
	 * viewport height the drawer is pinned to — so the panel jumped about
	 * while you were only trying to read the list. Locking the body stops
	 * both, and the drawer's own lists carry `overscroll-contain` so reaching
	 * the end of one does not start the page moving again.
	 */
	$effect(() => {
		if (!treeOpen) return;
		const previous = document.body.style.overflow;
		document.body.style.overflow = 'hidden';
		return () => {
			document.body.style.overflow = previous;
		};
	});
	/** Whether the desktop sidebar has room. Matches Tailwind's lg breakpoint. */
	let wideScreen = $state(false);

	/**
	 * The split this pane lives in, when it shares its tab with others.
	 *
	 * Polled with the tree rather than carried on the pane detail: the layout
	 * belongs to the TAB, and it changes when someone splits or closes a pane
	 * in the terminal, not when this conversation moves on.
	 */
	let workspaces = $state<WorkspaceNode[]>([]);
	let layoutFingerprint = '';
	let viewportOwned = $state(false);

	/** Whether the rebuilt split actually contains a given pane. */
	function treeHolds(node: SplitNode | undefined, paneId: string): boolean {
		if (!node) return false;
		if (node.kind === 'pane') return node.paneId === paneId;
		return treeHolds(node.first, paneId) || treeHolds(node.second, paneId);
	}

	/** The current tab layout also drives mobile geometry when its split is not drawn. */
	const viewportTab = $derived.by(() => {
		for (const workspace of workspaces) {
			for (const tab of workspace.tabs) {
				if (!tab.panes.some((p) => p.paneId === detail.paneId)) continue;
				const tabLayout = tab.layout;
				return tabLayout && treeHolds(tabLayout.tree, detail.paneId)
					? { ...tabLayout, tabId: tab.tabId, paneCount: tab.panes.length }
					: undefined;
			}
		}
		return undefined;
	});

	const splitLayout = $derived(
		prefs.value.splitPanes && viewportTab && viewportTab.paneCount > 1 ? viewportTab : undefined
	);

	$effect(() => {
		panesStore.start();
		return () => panesStore.stop();
	});

	// The shared tree, taken only when the split geometry changed: a new
	// workspaces array on every poll would rebuild the split for nothing.
	$effect(() => {
		const next = panesStore.value?.workspaces;
		if (!next) return;
		const fingerprint = splitLayoutFingerprint(next);
		if (fingerprint !== layoutFingerprint) {
			layoutFingerprint = fingerprint;
			workspaces = next;
		}
	});

	/**
	 * The drawer closes once the new pane has loaded, NOT when the link is
	 * tapped.
	 *
	 * Closing it in the click handler unmounted the anchor mid-gesture, and on
	 * touch that cancelled the navigation outright — the tap did nothing at
	 * all, while a mouse click completed and hid the bug.
	 */
	let drawerPane = '';
	$effect(() => {
		const pane = detail.paneId;
		// Only when the pane actually CHANGES. `detail` is replaced on every
		// refresh, so an effect that merely reads it fires every few seconds —
		// which slammed the drawer shut the instant it was opened.
		if (drawerPane && drawerPane !== pane) treeOpen = false;
		drawerPane = pane;
	});

	// The shared breakpoints, so `tight` is available here too. This page kept
	// its own copy of the `lg` query, which is the drift `wide.svelte.ts` was
	// written to stop; `wideScreen` now follows the shared one.
	$effect(() => watchWide());
	$effect(() => {
		wideScreen = layout.wide;
		// A drawer left open behind a rotation would sit under the sidebar.
		if (layout.wide) treeOpen = false;
	});

	function prose(message: { blocks?: Block[] }): Block[] {
		return proseBlocks(message.blocks);
	}

	function work(message: { blocks?: Block[] }): Block[] {
		return workBlocks(message.blocks);
	}

	/** Whether an optional non-prose block in this turn will actually draw. */
	function optionalWorkVisible(message: { blocks?: Block[] }): boolean {
		return work(message).some((block) =>
			block.kind === 'thinking' ? prefs.value.showThinking : showTools
		);
	}

	/**
	 * The manual harness controls: the screen peek and the key strip together.
	 * They belong together — you press a key and watch the screen react — and
	 * the ⌨ button is what shows and hides them. `keyStrip` in Settings only
	 * decides whether they start open.
	 */
	let showControls = $state(prefs.value.keyStrip === 'always');
	let draft = $state('');
	let draftPaneId = '';
	let draftStore: SessionDraftStore | undefined;

	/** A draft that starts with `!` is a shell command the harness will run. */
	// The bare `!` counts: the box must say what it is the moment the key is
	// pressed, not once a command has been typed after it.
	const isShell = $derived(draft.startsWith('!'));

	let textarea = $state<HTMLTextAreaElement | undefined>();
	/**
	 * Hidden input: by hand, or because the pane asks for a password. A phone
	 * keyboard stops suggesting and learning only for a real password field,
	 * so the box swaps to one. What is typed there lives only in `secretValue`:
	 * never the saved draft, never an echo bubble, dropped if the send fails.
	 */
	let composerLocked = $state(false);
	let secretValue = $state('');
	const composerMasked = $derived(composerLocked || detail.secret === true);
	$effect(() => {
		if (!composerMasked) secretValue = '';
		else if (dictating) stopDictation();
	});
	let terminalInput = $state<HTMLInputElement>();

	/** Put typing where the newly selected pane expects it, without moving the transcript. */
	async function focusPaneInput() {
		await tick();
		(terminalInput ?? textarea)?.focus({ preventScroll: true });
	}

	/** Select a pane and leave the keyboard ready there, even when it is already open. */
	async function openSplitPane(paneId: string) {
		if (paneId !== detail.paneId) {
			await goto(resolve('/a/[pane]', { pane: paneId }), {
				replace: prefs.value.backTo === 'home'
			});
		}
		await focusPaneInput();
	}

	/**
	 * The `/` list. The harness's own popup never reaches the phone (a
	 * message is sent whole), so bordr keeps the list itself: the harness's
	 * built-ins plus the person's skills, commands and plugins, fetched once
	 * per pane the first time a slash is typed and ranked here as they type.
	 */
	let commandList = $state<SlashCommand[] | null>(null);
	let commandsPane = '';
	let commandsLoading = false;
	let commandIndex = $state(0);
	let previousSlashQuery: string | null = null;
	let commandBox = $state<HTMLDivElement | undefined>();
	/** The draft while it is still a single slash-word: the query for the list. */
	const slashQuery = $derived(/^\/\S*$/.test(draft) ? draft : null);
	const suggestions = $derived(
		slashQuery && commandList ? rankCommands(commandList, slashQuery) : []
	);
	const selectedCommand = $derived(suggestions[commandIndex] ?? suggestions[0]);
	$effect(() => {
		const query = slashQuery;
		if (query !== previousSlashQuery) {
			previousSlashQuery = query;
			commandIndex = 0;
		}
		if (suggestions.length > 0 && commandIndex >= suggestions.length) commandIndex = 0;
	});
	$effect(() => {
		if (!slashQuery) return;
		const pane = detail.paneId;
		if (commandsPane === pane && (commandList !== null || commandsLoading)) return;
		commandsPane = pane;
		commandsLoading = true;
		commandList = null;
		fetch(`/api/agents/${encodeURIComponent(pane)}/commands`)
			.then((r) => (r.ok ? r.json() : null))
			.then((body: { commands?: SlashCommand[] } | null) => {
				commandList = body?.commands ?? [];
			})
			.catch(() => {
				commandList = [];
			})
			.finally(() => {
				commandsLoading = false;
			});
	});

	/** Fill the command in and hand focus back; the send button is beside it. */
	function pickCommand(command: SlashCommand) {
		draft = `/${command.name} `;
		textarea?.focus();
	}

	/** Move the highlighted slash command and keep it inside the scroll box. */
	function moveCommand(by: number) {
		if (suggestions.length === 0) return;
		commandIndex = (commandIndex + by + suggestions.length) % suggestions.length;
		requestAnimationFrame(() => {
			commandBox
				?.querySelector<HTMLElement>('[aria-selected="true"]')
				?.scrollIntoView({ block: 'nearest' });
		});
	}
	let busy = $state(false);
	/**
	 * Which picker option is in flight, and whether a stop is.
	 *
	 * `busy` alone only said "something is happening somewhere on this page",
	 * so every option dimmed together and the one you actually tapped was not
	 * marked. On a slow link that reads as nothing having happened, and the
	 * next tap sends a second keystroke to a terminal.
	 */
	let sendingIndex = $state(-1);
	/** The pane an answer is going out on, so only a tap there waits behind it. */
	let answeringPane = '';
	/**
	 * Boxes just ticked, drawn at once while the server confirms: on a bad link
	 * the box sat unchanged for seconds and the next tap un-ticked it.
	 */
	let pendingTicks = $state<PendingTicks>({});
	/** Boxes tapped while an earlier tick was still going out, in tap order. */
	let tickQueue = $state<QueuedTick[]>([]);
	/** A tick the server never confirms must not leave a guess on screen. */
	const holds = tickHolds((key) => (pendingTicks = withoutTick(pendingTicks, key)));
	let stopping = $state(false);

	/**
	 * A question this pane has already answered, kept until the picker for it
	 * actually goes away.
	 *
	 * `detail.picker` is read off the terminal screen, so it survives the
	 * answer by however long the next read takes. Without this the card went
	 * spinner, then back to looking like a brand new unanswered question, then
	 * vanished a second or two later — and the obvious thing to do with a
	 * question that has apparently come back is to answer it again.
	 *
	 * Only set when the SERVER confirmed the screen moved (`outcome:
	 * 'accepted'`), and only for a single-select answer: a checkbox tick is
	 * `accepted` too but leaves the question open, and holding it hid the card
	 * and its Submit button mid-choice. An unconfirmed send leaves the card up
	 * on purpose: that is the case where you do need to look.
	 *
	 * Keyed on the question and its options, not on a flag, so the next
	 * question — even one asked a moment later — is not swallowed with it.
	 */
	let answeredKey = $state('');
	let answeredAt = $state(0);
	let answeredPaneId = $state('');
	let answeredScope = $state('');
	/** The question being answered right now: hidden from the tap, not from the reply. */
	let sendingKey = $state('');
	let sendingPaneId = $state('');
	let sendingScope = $state('');

	const pickerKey = $derived(pickerIdentity(detail.picker));
	const pickerHoldKey = $derived(heldKey(detail.picker, detail.agent));
	/** When the last refresh the page applied was started; see `answerHeld`. */
	let freshAt = $state(0);
	/** Off until the page's code runs: a tap on the server-drawn card did nothing. */
	let hydrated = $state(false);

	/**
	 * Held for at most this long. If the picker is still on screen after it,
	 * something did not go the way the server said it did, and a card you
	 * cannot see is worse than one that came back.
	 */
	const ANSWERED_HOLD_MS = 8_000;

	let now = $state(Date.now());
	$effect(() => {
		if (!answeredKey) return;
		const timer = setInterval(() => {
			now = Date.now();
			// Once the hold is up the key has done its job, whether or not the
			// picker went away — dropping it stops this tick rather than leaving
			// a half-second timer running for as long as the pane stays open.
			if (!answerHeld({ answeredAt, freshAt, now }, ANSWERED_HOLD_MS)) answeredKey = '';
		}, 500);
		return () => clearInterval(timer);
	});

	const askHidden = $derived(
		cardHeld(
			{
				paneId: detail.paneId,
				scope: detail.readScope ?? '',
				pickerKey: pickerHoldKey,
				sendingScope,
				sendingPaneId,
				sendingKey,
				answeredPaneId,
				answeredScope,
				answeredKey,
				answeredAt,
				freshAt,
				now
			},
			ANSWERED_HOLD_MS
		)
	);

	$effect(() => {
		const shown = Boolean(detail.picker && detail.picker.options.length > 0 && !askHidden);
		clientTrace(
			'card',
			{ shown, held: Boolean(detail.picker) && askHidden, answered: answeredKey !== '' },
			pickerKey
		);
	});

	// The picker went away, which is the answer landing: forget it, so an
	// identical question later is not matched against a stale key.
	$effect(() => {
		if (!detail.picker && answeredKey) answeredKey = '';
	});
	let shown = $state(TAIL);
	let loadingEarlier = $state(false);
	let attachments = $state<File[]>([]);
	// Whether this draft will actually run as a command. With a question on
	// screen it is typed into the question, and with a photo it is the caption:
	// both are text, and text keeps the keyboard's help.
	const shellKeyboard = $derived(isShell && !detail.picker && attachments.length === 0);
	let previews = $state<string[]>([]);
	// $state because the composer is now one branch of a conditional: the
	// binding is written when that branch mounts, not once at startup.
	let fileInput = $state<HTMLInputElement | undefined>();
	let dictating = $state(false);
	/** What the engine is hearing right now, before it commits a sentence. */
	let interim = $state('');
	let recognition: { stop: () => void; start: () => void } | null = null;
	/** The person's intent, distinct from whether the engine happens to be running. */
	let wantDictation = false;
	let dictationStartedAt = 0;
	let quickEnds = 0;
	/** The draft as it stood when the current engine session began. */
	let dictationBase = '';
	/**
	 * Screen Wake Lock, held while dictating. The phone's screen timing out
	 * locks the page and kills the microphone mid-sentence; holding the lock
	 * keeps the display on until stop is tapped. Best effort: unsupported
	 * browsers simply time out as before.
	 */
	let wakeLock: WakeLockSentinel | null = null;
	let screenHeld = $state(false);

	async function holdScreen() {
		if (wakeLock || !('wakeLock' in navigator)) return;
		try {
			wakeLock = await navigator.wakeLock.request('screen');
			screenHeld = true;
			wakeLock.addEventListener('release', () => {
				wakeLock = null;
				screenHeld = false;
			});
		} catch {
			// Denied (low battery mode, or not a secure context): dictation still works.
		}
	}

	function releaseScreen() {
		void wakeLock?.release();
		wakeLock = null;
		screenHeld = false;
	}

	/** The browser drops the lock when the page is hidden; take it back on return. */
	function onVisibility() {
		markRead();
		if (document.visibilityState !== 'visible') return;
		// Whatever happened while the phone was locked has not been fetched.
		refreshGate.call();
		if (dictating) void holdScreen();
	}
	let closingContext = { current: '', siblings: [] as string[], all: [] as string[] };
	let resourceMenu = $state<{ target: ControlTarget; x: number; y: number } | null>(null);
	let contextControlTarget = $state<ControlTarget | null>(null);
	let controlIntent = $state<'rename' | 'close' | null>(null);

	function openResourceMenu(target: ControlTarget, event: MouseEvent) {
		event.preventDefault();
		// Keep either the short tab menu or full pane menu inside the viewport.
		const height = target.scope === 'pane' ? (target.canSwap ? 296 : 260) : 80;
		resourceMenu = {
			target,
			x: Math.max(8, Math.min(event.clientX || 8, window.innerWidth - 216)),
			y: Math.max(8, Math.min(event.clientY || 8, window.innerHeight - height - 8))
		};
	}

	async function chooseResourceAction(action: ResourceAction) {
		if (!resourceMenu) return;
		const selected = resourceMenu.target;
		if (action === 'rename' || action === 'close') {
			contextControlTarget = selected;
			controlIntent = action;
			resourceMenu = null;
			controlling = true;
			return;
		}
		resourceMenu = null;
		const from = detail.paneId;
		try {
			const response = await track(() =>
				fetch('/api/control', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ action, scope: 'pane', id: selected.id })
				})
			);
			const body = (await response.json().catch(() => null)) as {
				message?: string;
				paneId?: string;
			} | null;
			if (!response.ok) throw new Error(body?.message ?? `That did not work (${response.status}).`);
			if (body?.paneId) await openSplitPane(body.paneId);
			else await invalidateAll();
		} catch (e) {
			if (detail.paneId === from) sendError = failureText(e, 'action');
		}
	}

	function closeControls() {
		controlling = false;
		contextControlTarget = null;
		controlIntent = null;
	}

	async function afterControl(action: 'focus' | 'rename' | 'close', target: ControlTarget) {
		if (action !== 'close') {
			await invalidateAll();
			if (action === 'focus') await focusPaneInput();
			return;
		}
		const affectsCurrent =
			(target.scope === 'pane' && target.id === detail.paneId) ||
			(target.scope === 'tab' && target.id === detail.tabId);
		// Closing a background tab or sibling pane leaves this conversation valid.
		if (!affectsCurrent) {
			await invalidateAll();
			return;
		}
		// Replace rather than push: the pane behind this entry is gone, so back
		// would land on a 404 for something the reader closed on purpose.
		const next = afterClose({
			scope: target.scope,
			...closingContext
		});
		await goto(next ? resolve('/a/[pane]', { pane: next }) : resolve('/'), {
			replace: true
		});
	}

	let controlling = $state(false);
	let worktrees = $state(false);
	/** The pane, and the tab holding it — both worth naming, one sheet. */
	const controlTargets = $derived(
		[
			{ scope: 'pane' as const, id: detail.paneId, label: detail.title || detail.paneId },
			detail.tabId ? { scope: 'tab' as const, id: detail.tabId, label: detail.tabLabel } : null,
			// The name in the sidebar. Left out, a rename from here only ever
			// reached the pane, which nothing on the phone shows.
			detail.workspaceId
				? {
						scope: 'workspace' as const,
						id: detail.workspaceId,
						label: detail.workspaceLabel
					}
				: null
		].filter((target) => target !== null)
	);
	/** A pane on this host's herdr-core: only its terminal is ours to close. */
	const onCore = $derived(agentStore.compat?.backend === 'core' && !detail.paneId.includes('~'));
	const shownControlTargets = $derived(
		(contextControlTarget ? [contextControlTarget] : controlTargets).filter(
			(t) => !onCore || t.scope === 'pane'
		)
	);

	let statusOpen = $state(false);
	let uncertain = $state<string | null>(null);
	let sendError = $state<string | null>(null);
	/**
	 * A notice belongs to the pane it happened on. This page outlives the pane
	 * (only the `[pane]` param changes), so one failed call used to sit above
	 * the input of every session opened after it.
	 */
	let noticePane = '';
	$effect(() => {
		if (noticePane === detail.paneId) return;
		noticePane = detail.paneId;
		sendError = null;
		uncertain = null;
	});
	let scrollback = $state<string | null>(null);
	let scrollbackLines = $state(400);
	let loadingBack = $state(false);
	let scrollbackError = $state<string | null>(null);
	let flashKey = $state('');

	/** Sub-agents this session has spawned, and the one being read. */
	const subs = $derived(detail.subagents ?? []);
	/**
	 * Running sub-agents are live information and belong at the top; finished
	 * ones are an archive and do not.
	 *
	 * The strip used to list every sub-agent a session had ever spawned, for as
	 * long as the session lived — four research agents that finished ninety
	 * minutes ago still sat across the header, growing the sticky bar and
	 * pushing the transcript down, with nothing left to say. The finished ones
	 * are still one tap away behind their count.
	 */
	const strip = $derived(prefs.value.subagentStrip);
	const running = $derived(subs.filter((a) => !a.done));
	const finished = $derived(subs.filter((a) => a.done));
	let showFinished = $state(false);
	// 'all' is the old behaviour, kept for anyone who wants it: every sub-agent
	// the session ever spawned, with no count to expand.
	const shownSubs = $derived(strip === 'all' || showFinished ? [...running, ...finished] : running);
	const openSubAgent = $derived(subs.find((a) => a.id === openSub) ?? null);
	/**
	 * Workflows with unreturned results, one chip each. A journal proves what
	 * returned, not process liveness; stopped and unknown runs must not spin.
	 */
	const workflows = $derived.by(() => {
		const runs: Record<
			string,
			{ name: string; total: number; done: number; termination?: string }
		> = {};
		for (const a of subs) {
			if (!a.workflow) continue;
			const run = (runs[a.workflow.runId] ??= { name: a.workflow.name, total: 0, done: 0 });
			run.total++;
			if (a.done) run.done++;
			if (a.workflow.termination) run.termination = a.workflow.termination;
		}
		return Object.entries(runs).filter(([, r]) => r.done < r.total);
	});

	/**
	 * Restore and save the composer by pane. The store collapses a typing burst
	 * into one localStorage write, while pane changes flush the old pane first.
	 */
	$effect(() => {
		const paneId = detail.paneId;
		const draftValue = draft;
		if (!draftStore) return;
		if (draftPaneId !== paneId) {
			draftPaneId = paneId;
			draft = draftStore.load(paneId);
			// A lock and a half-typed password belong to the pane they were for.
			composerLocked = false;
			secretValue = '';
			return;
		}
		draftStore.schedule(paneId, draftValue);
	});

	/**
	 * A pane with no agent in it.
	 *
	 * herdr leaves the agent field off a plain shell, which the detail turns
	 * into 'unknown'; every real harness names itself.
	 */
	const shellPane = $derived(detail.agent === '' || detail.agent === 'unknown');

	/**
	 * Which view this pane gets.
	 *
	 * 'auto' is the default and picks per pane, because the two views are good
	 * at different things. A shell HAS no transcript — conversation mode falls
	 * back to a screen dump for one anyway — while an agent's transcript reads
	 * back through the whole session, which the screen cannot: herdr keeps
	 * about a screenful per pane and no more.
	 */
	const terminalView = $derived(
		prefs.value.paneView === 'terminal' || (prefs.value.paneView === 'auto' && shellPane)
	);

	/**
	 * The status footer with its terminal colour. `statusAnsi` carries the
	 * same lines as `statusLines` with their escapes intact; the fallback
	 * covers a payload cached on a phone that has not reloaded yet.
	 */
	/** Transcript, banners and composer always take the space beside the sidebar. */
	const widths = 'max-w-screen-sm lg:max-w-none';

	const statusRows = $derived(detail.statusAnsi?.length ? detail.statusAnsi : detail.statusLines);

	/**
	 * The model and effort, off the plain status lines.
	 *
	 * `statusLines` rather than `statusAnsi`: the two carry the same text and
	 * only the plain one is free of escape sequences, which would land in the
	 * middle of a field this has to cut at a glyph boundary.
	 */
	const modelLine = $derived.by(() => {
		if (prefs.value.headerModel === 'off') return { model: '', effort: '' };
		const line = parseModelLine(detail.statusLines ?? []);
		// The transcript is the source: the HARNESS wrote it, so it reads the
		// same on every machine. The status line only stands in for a harness
		// whose transcript bordr could not read — it is the USER'S line, laid
		// out however they like, so it is a fallback and never the truth.
		const model = detail.model || line.model;
		// Effort exists nowhere else at all — not in either transcript, and not
		// in herdr, whose API schema does not contain the word once.
		return {
			model: shortModel(model, detail.agent),
			effort: prefs.value.headerModel === 'model' ? '' : line.effort
		};
	});

	/**
	 * How the harness shows on an agent bubble.
	 *
	 * 'edge' is the default because blending an accent into the background
	 * muddies it — orange into a light grey is a dull beige, and every theme
	 * colour it touches shifts. A stripe down the side carries the accent at
	 * full strength and leaves the bubble the colour it was.
	 */
	const accentMode = $derived(prefs.value.agentBubble ? 'off' : prefs.value.harnessAccent);

	/**
	 * A bubble drawn as an outline whose rule fades out from its own tail.
	 *
	 * `border-color` cannot take a gradient, so the rule is PAINTED rather
	 * than stroked: the fill is clipped to `padding-box`, the gradient to
	 * `border-box`, and the 1px border stays transparent — it exists only to
	 * reserve the strip the gradient shows through.
	 *
	 * The direction anchors on the speaker's own tail corner — `to top right`
	 * away from an agent's bottom-left, `to top left` away from a user's
	 * bottom-right — so both sides lean towards whoever is talking. A radial
	 * would not stretch with the message, but a diagonal keeps the two sides
	 * mirror images of each other, which is the point here.
	 *
	 * `fill` is the page colour by default, which is what makes it read as an
	 * outline; a bubble colour set in settings still wins, and then the same
	 * rule reads as a filled bubble with a fading edge.
	 */

	/**
	 * Fill and border are independent — either, both or neither — and each
	 * side has its own colour for each. Border alone is the outline look,
	 * fill alone is the older solid bubble, both is a filled bubble with a
	 * rule, neither leaves the text bare on the page.
	 *
	 * The three harness-accent modes still mean what they meant:
	 *
	 *   edge  the agent's border carries the harness colour (the default)
	 *   tint  it does too, and the fill takes the faint blend
	 *   off   the border falls back to the neutral edge — no harness anywhere
	 */
	const dark = $derived(prefs.resolvedTheme === 'dark');

	const agentBorder = $derived(
		prefs.value.bubbleBorder
			? prefs.value.agentBorder ||
					(accentMode === 'off' ? 'var(--edge)' : harnessHex(detail.agent, dark))
			: null
	);
	const userBorder = $derived(
		prefs.value.bubbleBorder
			? prefs.value.userBorder || (dark ? DEFAULT_USER.dark : DEFAULT_USER.light)
			: null
	);

	/**
	 * `fill` implies a fill even when the Fill toggle is off — picking it is
	 * asking for a harness-coloured bubble, and doing nothing until a second
	 * switch is also found would just read as broken.
	 */
	const agentFill = $derived(
		prefs.value.bubbleFill || accentMode === 'fill'
			? prefs.value.agentBubble ||
					(accentMode === 'fill'
						? harnessHex(detail.agent, dark)
						: accentMode === 'tint'
							? harnessBubble(detail.agent, dark, dark ? DEFAULT_FILL.dark : DEFAULT_FILL.light)
							: dark
								? DEFAULT_FILL.dark
								: DEFAULT_FILL.light)
			: null
	);
	const userFill = $derived(
		prefs.value.bubbleFill
			? prefs.value.userBubble || (dark ? DEFAULT_USER.dark : DEFAULT_USER.light)
			: null
	);

	/**
	 * Where a fill's fade ends.
	 *
	 * `auto` derives it from the fill so the text is readable by construction.
	 * `harness` hands the far end to the agent's own colour, which puts who is
	 * speaking into the bubble itself. `custom` is whatever was picked. Null
	 * means auto, which is what the component falls back to.
	 */
	function gradientEndFor(side: 'user' | 'agent'): string | null {
		if (prefs.value.fillStyle !== 'gradient') return null;
		const mode = prefs.value.gradientEnd;
		if (mode === 'custom') {
			return (side === 'user' ? prefs.value.userGradientEnd : prefs.value.agentGradientEnd) || null;
		}
		// The user has no harness of their own, so theirs stays derived.
		if (mode === 'harness' && side === 'agent') return harnessHex(detail.agent, dark);
		return null;
	}

	const agentEnd = $derived(gradientEndFor('agent'));
	const userEnd = $derived(gradientEndFor('user'));

	/** Text with no fill behind it sits on the page, so it takes the page's ink. */
	/**
	 * Text is picked against the fill it actually sits on, across the whole of
	 * it. A fill is a colour nobody chose for legibility — grok's rose and
	 * agy's lime want opposite text — and a faded one is two colours, so the
	 * choice has to hold at both ends.
	 */
	const gradient = $derived(prefs.value.fillStyle === 'gradient');
	const agentInk = $derived(
		!agentFill ? 'var(--ink)' : prefs.value.agentText || bubbleInk(agentFill, dark, gradient)
	);
	const userInk = $derived(
		!userFill ? 'var(--ink)' : prefs.value.userText || bubbleInk(userFill, dark, gradient, userEnd)
	);

	/**
	 * Whether the radio is on at all.
	 *
	 * `navigator.onLine` is a weak signal — it says the interface is up, not
	 * that anything is reachable — but it is the only one that is instant, and
	 * it is the one case where no amount of retrying helps.
	 */
	/**
	 * `data.offline` is the strongest signal there is: the load actually tried
	 * to reach bordr and could not, and what is on screen is the held copy.
	 * navigator.onLine only knows about the interface.
	 */

	const watched = $derived(data.watched);
	const visibleMessages = $derived(detail.messages.slice(-shown));
	const hidden = $derived(Math.max(0, detail.messages.length - shown));
	const canShowEarlier = $derived(hidden > 0 || detail.hasMore);
	const toolCount = $derived(visibleMessages.reduce((n, m) => n + m.tools.length, 0));
	const thinkingCount = $derived(
		visibleMessages.reduce(
			(total, message) =>
				total + (message.blocks ?? []).filter((block) => block.kind === 'thinking').length,
			0
		)
	);
	/** Common conversation choices, kept one tap away at every screen width. */
	const conversationToggles = $derived([
		{
			label: toolCount > 0 ? `Show tools (${toolCount})` : 'Show tools',
			hint: 'Tool calls and results, inline in the transcript.',
			on: showTools,
			onchange: () => {
				showTools = !showTools;
				prefs.set('showWork', showTools);
			}
		},
		{
			label: thinkingCount > 0 ? `Show thinking (${thinkingCount})` : 'Show thinking',
			hint: 'The agent’s thinking as separate, quiet rows.',
			on: prefs.value.showThinking,
			onchange: () => prefs.set('showThinking', !prefs.value.showThinking)
		},
		{
			label: 'Notify when this agent finishes',
			hint: 'A push for every done, not only when it needs you.',
			on: watched,
			onchange: () => void toggleWatch()
		}
	]);

	/**
	 * The transcript, with any still-unclaimed prompts after it.
	 *
	 * A queued prompt is NOT written to the transcript when you send it — the
	 * harness writes its file per turn, so it exists only on that pane's
	 * screen until the turn processes it.
	 *
	 * They go at the END, in the order they were sent. Slotting them by
	 * timestamp — after the last entry written before they were sent — put a
	 * queued prompt ABOVE the replies the agent went on to write, which reads
	 * as though it had already been answered. A queued prompt has not happened
	 * yet; the bottom of the transcript is where it belongs, and it moves into
	 * place on its own when the turn claims it.
	 */
	/**
	 * Where a bubble sits in a run of turns from the same speaker.
	 *
	 * Four consecutive replies from an agent are one piece of speech, not
	 * four separate shouts, so only the ends of a run get the full corner and
	 * only the last one gets a tail — the same rule every chat app uses.
	 */
	type RunPos = 'only' | 'first' | 'mid' | 'last';

	/** Preserve bubble joins when one turn has work between two bits of prose. */
	function bubbleRun(run: RunPos, segments: MessageSegment[], index: number): RunPos {
		const above =
			run === 'mid' ||
			run === 'last' ||
			segments.some((segment, i) => i < index && segment.kind === 'prose');
		const below =
			run === 'mid' ||
			run === 'first' ||
			segments.some((segment, i) => i > index && segment.kind === 'prose');
		return above && below ? 'mid' : above ? 'last' : below ? 'first' : 'only';
	}

	/**
	 * Pull a bubble up towards the one above it when they are the same run.
	 *
	 * The transcript lays every row out on one `gap-3`, which is right between
	 * turns and far too much inside one: four replies from the same agent are
	 * one piece of speech and were sitting as far apart as a question and its
	 * answer. Applied to the LOWER row of each pair, so only the joins tighten
	 * and the gap between speakers is untouched.
	 */
	function tight(run: RunPos): string {
		return run === 'mid' || run === 'last' ? '-mt-2' : '';
	}

	type Row =
		| {
				kind: 'message';
				message: (typeof visibleMessages)[number];
				key: string;
				run: RunPos;
				/** Pull this row towards the thinking-only row directly above it. */
				thinkingJoin: boolean;
		  }
		| { kind: 'pending'; sent: Pending; key: string; run: RunPos }
		| {
				kind: 'tools';
				blocks: Block[];
				/** How many of each tool, commonest first — the folded row's whole point. */
				tally: { name: string; n: number }[];
				key: string;
				run: RunPos;
		  };

	/** Who is talking, for run detection. A queued prompt is always yours. */
	function speakerOf(row: Row): string {
		if (row.kind === 'pending') return 'user';
		if (row.kind === 'tools') return 'assistant';
		return row.message.role;
	}

	/** A row whose only VISIBLE content is thinking.
	 *
	 * Pi commonly records one thinking block beside one tool call. When tools
	 * are hidden that is still a thinking-only row on screen, and it should join
	 * the next one. A todo remains visible regardless of the tools switch, so it
	 * must keep the normal gap.
	 */
	function thinkingOnly(row: Row): boolean {
		if (
			row.kind !== 'message' ||
			row.message.role !== 'assistant' ||
			!prefs.value.showThinking ||
			prose(row.message).length > 0 ||
			hasTodoPlan(row.message.blocks)
		) {
			return false;
		}
		const blocks = work(row.message);
		return (
			blocks.some((block) => block.kind === 'thinking') && (!showTools || onlyThinking(blocks))
		);
	}

	// Codex often puts prose and several calls in one message. Group the
	// visible calls in order, even when the run crosses a message boundary.
	function groupTools(rows: Row[]): Row[] {
		if (!prefs.value.groupTools || !showTools) return rows;
		type AssistantRow = Extract<Row, { kind: 'message' }>;
		type Call = Extract<Block, { kind: 'tool' }>;
		const out: Row[] = [];
		let calls: Call[] = [];
		let start: AssistantRow | undefined;
		let firstIndex = 0;
		let offset = 0;
		let plain: Block[] = [];
		let owner: AssistantRow | undefined;

		function flushPlain() {
			if (!owner || !plain.length) return;
			out.push({
				...owner,
				key: offset ? 'part' + offset + ':' + owner.key : owner.key,
				message: { ...owner.message, blocks: plain }
			});
			plain = [];
		}

		function append(row: AssistantRow, block: Block, index: number) {
			if (owner !== row) flushPlain();
			if (!plain.length) offset = index;
			owner = row;
			plain.push(block);
		}

		function flushCalls() {
			if (!start) return;
			if (calls.length === 1) append(start, calls[0], firstIndex);
			else {
				flushPlain();
				const counts: Record<string, number> = Object.create(null);
				for (const call of calls) counts[call.name] = (counts[call.name] ?? 0) + 1;
				out.push({
					kind: 'tools',
					blocks: calls,
					tally: Object.entries(counts)
						.map(([name, n]) => ({ name, n }))
						.sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)),
					key: 'g' + firstIndex + ':' + start.key,
					run: 'only'
				});
			}
			calls = [];
			start = undefined;
		}

		for (const row of rows) {
			if (
				row.kind !== 'message' ||
				row.message.role !== 'assistant' ||
				!row.message.blocks?.length
			) {
				flushCalls();
				flushPlain();
				out.push(row);
				continue;
			}
			for (const [index, block] of row.message.blocks.entries()) {
				if (block.kind === 'thinking' && !prefs.value.showThinking) continue;
				if (block.kind === 'tool' && block.supersededTodo) continue;
				if (block.kind === 'tool' && !todoPlanForBlock(block)) {
					if (!start) {
						start = row;
						firstIndex = index;
					}
					calls.push(block);
				} else {
					flushCalls();
					append(row, block, index);
				}
			}
		}
		flushCalls();
		flushPlain();
		return out;
	}

	/**
	 * A transcript window can grow backwards from 1 MiB to 4 MiB. Absolute
	 * array indexes then change for every existing turn, remounting open tools.
	 * Harness timestamps are stable across reparses; a tool identity separates
	 * most records written in the same millisecond, and `uniqueKeys` numbers
	 * the ones it cannot — parallel calls with the same summary, or an entry
	 * written twice — because a repeated key stops the whole list rendering.
	 */
	function messageRowKey(message: (typeof visibleMessages)[number], fallback: string): string {
		if (!message.at) return fallback;
		const tool = work(message).find((block) => block.kind === 'tool');
		const identity = tool ? `${tool.name}:${tool.summary}` : message.text.slice(0, 96);
		return `m${message.at}:${message.role}:${identity}`;
	}

	const openToolGroups = new SvelteSet<string>();
	function toggleToolGroup(event: MouseEvent, key: string) {
		event.preventDefault();
		const details = (event.currentTarget as HTMLElement).parentElement as HTMLDetailsElement;
		details.open = !details.open;
		if (details.open) {
			openToolGroups.add(key);
			if (openToolGroups.size > 512) {
				openToolGroups.delete(openToolGroups.values().next().value as string);
			}
		} else openToolGroups.delete(key);
	}

	function toolGroupDisclosure(node: HTMLDetailsElement, initialKey: string) {
		let key = initialKey;
		const remember = () => {
			if (node.open) openToolGroups.add(key);
			else openToolGroups.delete(key);
		};
		node.open = openToolGroups.has(key);
		node.addEventListener('toggle', remember);
		return {
			update(nextKey: string) {
				key = nextKey;
				node.open = openToolGroups.has(key);
			},
			destroy: () => node.removeEventListener('toggle', remember)
		};
	}

	// Numbered over the whole transcript, not the visible slice: the slice's top
	// edge moves with every new message, and a repeat numbered within it would
	// renumber — and remount — as its twin scrolled off the top.
	const messageKeys = $derived(
		uniqueKeys(detail.messages.map((message, i) => messageRowKey(message, `m${i}`)))
	);

	const rows = $derived.by((): Row[] => {
		const base = detail.messages.length - visibleMessages.length;
		const initial: Row[] = visibleMessages.map((message, i) => ({
			kind: 'message' as const,
			message,
			key: messageKeys[base + i],
			run: 'only' as RunPos,
			thinkingJoin: false
		}));
		// Slot each queued prompt where it was actually sent, not at the end.
		// Appending piled every unclaimed prompt below whatever the agent said
		// afterwards, so a question asked mid-turn ended up underneath the
		// answer to the one before it. `Message.at` exists for this.
		//
		// A transcript with no timestamps at all (an adapter that does not say)
		// leaves every comparison false and they append, exactly as before.
		for (const sent of [...pendingSends].sort((a, b) => a.at - b.at)) {
			const at = (row: Row) =>
				row.kind === 'message' ? (row.message.at ?? 0) : row.kind === 'pending' ? row.sent.at : 0;
			let i = initial.findIndex((row) => at(row) > sent.at);
			if (i < 0) i = initial.length;
			initial.splice(i, 0, { kind: 'pending', sent, key: `p${sent.id}`, run: 'only' as RunPos });
		}

		const out = groupTools(initial);
		// Join adjacent VISIBLE thinking-only rows. A hidden tool-only turn is not
		// a gap on screen and must not break the stack; a visible tool or reply is.
		let previousThinking = false;
		for (const row of out) {
			if (row.kind === 'message' && thinkingOnly(row)) {
				row.thinkingJoin = previousThinking;
				previousThinking = true;
				continue;
			}
			const hiddenAssistantWork =
				row.kind === 'message' &&
				row.message.role === 'assistant' &&
				!row.message.text &&
				prose(row.message).length === 0 &&
				!hasTodoPlan(row.message.blocks) &&
				!optionalWorkVisible(row.message);
			if (!hiddenAssistantWork) previousThinking = false;
		}

		// Second pass, once the list is whole: a row's place in its run depends
		// on both neighbours, which the map above cannot see.
		//
		// Only rows that actually DRAW a bubble take part. A turn that was
		// nothing but tool calls renders its work and no bubble at all, so
		// counting it would put the tail on the wrong message — and it is the
		// same agent still talking, so it must not break the run either.
		const drawn = out.filter(
			(row) =>
				(row.kind === 'pending' && row.sent.state !== 'accepted') ||
				(row.kind === 'message' && prose(row.message).length > 0)
		);
		for (let i = 0; i < drawn.length; i++) {
			const me = speakerOf(drawn[i]);
			const above = i > 0 && speakerOf(drawn[i - 1]) === me;
			const below = i < drawn.length - 1 && speakerOf(drawn[i + 1]) === me;
			drawn[i].run = above && below ? 'mid' : above ? 'last' : below ? 'first' : 'only';
		}
		return out;
	});

	/**
	 * Prompts that herdr has accepted but the transcript has not caught up
	 * with yet.
	 *
	 * The harness writes its file when it starts the turn, which for a queued
	 * prompt is after whatever it is already doing — so a sent message could
	 * sit invisible for minutes and look like it never went. These are shown
	 * as your own message straight away, and retired the moment the real one
	 * appears.
	 */
	/**
	 * `sending` means the POST is still in flight, `queued` means herdr has it.
	 *
	 * The bubble appears on the first of those, not the second: on a phone the
	 * round trip is long enough that a tapped send looked like it had gone
	 * nowhere, and people tap again. Showing it immediately is only honest if
	 * a refusal takes it back, which `send()` does — the text returns to the
	 * composer and the error says why.
	 */
	type Pending = PendingSend;
	let pendingSends = $state<Pending[]>([]);
	let pendingSeq = 0;

	/**
	 * Queued prompts survive leaving the conversation.
	 *
	 * They used to be component state, so switching agent or reloading lost
	 * them — and a queued prompt is exactly the thing you leave the app and
	 * come back to check on. Stored per pane, because they belong to that
	 * agent's queue and nothing else.
	 */
	function pendingStorageKey(paneId: string): string {
		return `bordr-pending:${paneId}`;
	}

	const PENDING_KEY = $derived(pendingStorageKey(detail.paneId));
	/** A prompt still unclaimed after this long is not coming back. */
	const PENDING_TTL_MS = 6 * 60 * 60 * 1000;

	$effect(() => {
		// Re-runs when the pane changes, which is what makes switching agents
		// load that agent's queue rather than keeping the last one's.
		const key = PENDING_KEY;
		let restored: Pending[] = [];
		try {
			const raw = JSON.parse(localStorage.getItem(key) ?? '[]');
			const now = Date.now();
			if (Array.isArray(raw)) {
				restored = raw
					.filter(
						(p) =>
							p &&
							typeof p.text === 'string' &&
							(p.state === 'sending' ||
								p.state === 'unconfirmed' ||
								now - Number(p.at ?? 0) < PENDING_TTL_MS)
					)
					.map(restorePending);
			}
		} catch {
			// Unreadable storage is not a reason to lose the conversation.
		}
		pendingSeq = restored.reduce((n, p) => Math.max(n, Number(p.id) || 0), 0);
		pendingSends = restored;
	});

	$effect(() => {
		const key = PENDING_KEY;
		const value = pendingSends;
		try {
			if (value.length === 0) localStorage.removeItem(key);
			else localStorage.setItem(key, JSON.stringify(value));
		} catch {
			// Private mode, or storage full. The echo still works in-session.
		}
	});

	/** A resolved request belongs to its original pane, even when it is no longer visible. */
	function acknowledgePending(paneId: string, id: number, patch: Partial<Pending>) {
		const update = (items: Pending[]) => items.map((p) => (p.id === id ? { ...p, ...patch } : p));
		if (detail.paneId === paneId) pendingSends = update(pendingSends);
		try {
			const key = pendingStorageKey(paneId);
			const stored = JSON.parse(localStorage.getItem(key) ?? '[]');
			if (Array.isArray(stored)) localStorage.setItem(key, JSON.stringify(update(stored)));
		} catch {
			// Persistence is best effort; the visible echo still receives the acknowledgment.
		}
	}

	/** Remove an optimistic send after its request failed on a pane now off-screen. */
	function removeStoredPending(paneId: string, id: number) {
		const key = pendingStorageKey(paneId);
		try {
			const stored: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
			if (!Array.isArray(stored)) return;
			const kept = stored.filter((pending) => Number(pending?.id) !== id);
			if (kept.length > 0) localStorage.setItem(key, JSON.stringify(kept));
			else localStorage.removeItem(key);
		} catch {
			// Best effort, like the pending queue itself.
		}
	}

	/**
	 * A clock for the grace period below, ticking only while a prompt waits.
	 *
	 * The effect that retires prompts used to re-run on every poll, because
	 * every poll brought a new `detail`. An unchanged transcript now comes back
	 * as a 304 carrying the SAME detail object, so nothing re-ran it — and the
	 * grace period is measured in time, which was not one of its inputs, so a
	 * prompt the agent never took said "queued" forever.
	 */
	const PENDING_TICK_MS = 5_000;
	let pendingClock = $state(Date.now());
	const awaiting = $derived(pendingSends.length > 0);
	$effect(() => {
		if (!awaiting) return;
		pendingClock = Date.now();
		const timer = setInterval(() => {
			pendingClock = Date.now();
		}, PENDING_TICK_MS);
		return () => clearInterval(timer);
	});

	$effect(() => {
		if (pendingSends.length === 0) return;

		/**
		 * What has actually landed in the transcript.
		 *
		 * Matched on text rather than order: a queued prompt can land after a
		 * later one, and the harness may rewrite the tail as it goes.
		 *
		 * A `!` command contributes NO text — its content is a tool block — so
		 * it has to be recovered from the block's own command, or every shell
		 * command sent from the phone stayed "queued" forever.
		 */
		/**
		 * Compared on words, not on bytes.
		 *
		 * A prompt is typed into a terminal on its way to the harness, and what
		 * comes back out is not always character-for-character what went in —
		 * a multi-line prompt in particular can land with its newlines turned
		 * into spaces. Exact matching meant those never retired: the bubble sat
		 * there saying "queued" for the rest of the session, long after the
		 * agent had read it and answered.
		 */

		const landed = transcriptPrompts(detail.messages);

		// The rule itself is in src/lib/pending-sends.ts, with its tests — it is the
		// one that lost messages, and it is easier to get wrong than it looks.
		const settled = detail.status === 'idle' || detail.status === 'done';
		// The clock, not Date.now(): reading it is what re-runs this as time
		// passes. It trails real time by at most one tick.
		const still = keepPending(pendingSends, landed, settled, pendingClock, data.megabytes);
		if (still.length !== pendingSends.length) pendingSends = still;
	});

	/**
	 * The list store, not a second raw EventSource: it already owns the
	 * reconnect logic, and its agent list is what swipe navigates through — so
	 * "next agent" always means the next one the list would show.
	 */
	const store = agentStore;
	/**
	 * Swiping walks the list as it is filtered, not as it would be unfiltered:
	 * "next" has to land on a row you could have tapped.
	 *
	 * A pane you opened before setting the filter can fall outside it. That is
	 * handled by `position`, which reports -1 and simply hides the counter,
	 * rather than by dropping the filter behind your back.
	 */
	const order = $derived(
		flatOrder(
			store.agents,
			prefs.value.groupBy,
			prefs.value.sort,
			prefs.value.listFilter,
			prefs.value.herdrLook ? 'herdr' : 'bordr',
			prefs.value.machineFilter
		)
	);
	const position = $derived(order.indexOf(detail.paneId));

	const speechSupported =
		typeof window !== 'undefined' &&
		('SpeechRecognition' in window || 'webkitSpeechRecognition' in window);

	/** Web Speech's error codes are not sentences; these are. */
	const DICTATION_ERRORS: Record<string, string> = {
		'not-allowed': 'Microphone permission was refused.',
		'service-not-allowed': 'Microphone permission was refused.',
		'no-speech': 'No speech heard.',
		network: 'Dictation needs a network connection.',
		'audio-capture': 'No microphone found.'
	};

	function stopDictation() {
		wantDictation = false;
		recognition?.stop();
		recognition = null;
		dictating = false;
		interim = '';
		releaseScreen();
	}

	function toggleDictation() {
		if (dictating) {
			stopDictation();
			return;
		}
		type RecognitionCtor = new () => {
			lang: string;
			interimResults: boolean;
			continuous: boolean;
			onresult: (e: {
				resultIndex: number;
				results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }>;
			}) => void;
			onend: () => void;
			onerror: (event: { error?: string }) => void;
			start: () => void;
			stop: () => void;
		};
		const Ctor =
			(
				window as unknown as {
					SpeechRecognition?: RecognitionCtor;
					webkitSpeechRecognition?: RecognitionCtor;
				}
			).SpeechRecognition ??
			(window as unknown as { webkitSpeechRecognition?: RecognitionCtor }).webkitSpeechRecognition;
		if (!Ctor) return;
		const r = new Ctor();
		r.lang = prefs.value.dictationLang;
		r.interimResults = true;
		// One utterance per engine session. Android's engine does not really
		// do continuous mode: it re-delivers the sentence so far, longer each
		// time and each copy marked final, so appending per event produced
		// "I'm I'm just I'm just testing…". The hold loop below restarts the
		// engine after each utterance, which is what "continuous" meant anyway.
		r.continuous = false;
		r.onresult = (e) => {
			// Rebuilt from the WHOLE result list every time, never appended;
			// see mergeResults for the Android shapes that made this necessary.
			const merged = mergeResults(dictationBase, e.results);
			draft = merged.draft;
			interim = merged.interim;
		};
		r.onend = () => {
			interim = '';
			// The engine ends itself after each utterance (and on every pause
			// on Android; there is no setting for it). While the person still
			// wants to dictate, fold what landed into the base and start it
			// again, unless it is ending so fast that restarting would spin.
			if (wantDictation && prefs.value.dictationHold) {
				quickEnds = Date.now() - dictationStartedAt < 1_000 ? quickEnds + 1 : 0;
				if (quickEnds < 3) {
					dictationBase = draft;
					dictationStartedAt = Date.now();
					try {
						r.start();
						return;
					} catch {
						// fall through: the engine refused a restart
					}
				}
				sendError = 'Dictation keeps stopping; the speech engine is not cooperating.';
			}
			dictating = false;
			recognition = null;
			wantDictation = false;
			releaseScreen();
		};
		r.onerror = (event) => {
			const code = event.error ?? 'unknown';
			// Silence is not a fault while holding: onend follows and restarts.
			if (code === 'no-speech' && wantDictation && prefs.value.dictationHold) return;
			// A deliberate stop reports 'aborted'; nothing to say about it.
			if (code === 'aborted' && !wantDictation) return;
			wantDictation = false;
			dictating = false;
			recognition = null;
			interim = '';
			releaseScreen();
			sendError = DICTATION_ERRORS[code] ?? `Dictation failed: ${code}.`;
		};
		recognition = r;
		wantDictation = true;
		dictating = true;
		quickEnds = 0;
		dictationBase = draft;
		dictationStartedAt = Date.now();
		r.start();
		void holdScreen();
	}

	function clearAttachments() {
		for (const url of previews) URL.revokeObjectURL(url);
		previews = [];
		attachments = [];
	}

	/** Photos still being shrunk; the send button waits for them. */
	let preparing = $state(0);

	/**
	 * A screenshot pasted straight into the box.
	 *
	 * Ctrl/Cmd-V with an image on the clipboard is how anyone on a desktop
	 * shares a screenshot, and reaching for the camera button to find a file
	 * they never saved is the wrong shape. Same path as the picker, so the
	 * shrink, the cap of six and the previews all apply unchanged.
	 */
	async function onPaste(event: ClipboardEvent) {
		const items = [...(event.clipboardData?.items ?? [])];
		const images = items
			.filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
			.map((item) => item.getAsFile())
			.filter((file): file is File => file !== null);
		if (images.length === 0) return;
		// Only once there is definitely an image: otherwise this would eat a
		// perfectly ordinary text paste.
		event.preventDefault();
		await attach(images);
	}

	async function addFiles(input: HTMLInputElement) {
		const picked = [...(input.files ?? [])];
		// Cleared so the same photo can be picked again after a removal —
		// an unchanged selection fires no change event.
		input.value = '';
		await attach(picked);
	}

	/**
	 * Photos that arrived through the Android share sheet.
	 *
	 * /share stashed them and the agents list sent you here with their names.
	 * Fetched back through the uploads route and attached exactly as a picked
	 * or pasted photo would be, then the query is cleared so a reload does not
	 * attach them a second time.
	 */
	async function claimShared() {
		const names = (page.url.searchParams.get('shared') ?? '').split(',').filter(Boolean);
		if (names.length === 0) return;
		const text = page.url.searchParams.get('text') ?? '';
		const files: File[] = [];
		for (const name of names) {
			try {
				const res = await fetch(`/api/uploads/${encodeURIComponent(name)}`);
				if (!res.ok) continue;
				const blob = await res.blob();
				files.push(new File([blob], name, { type: blob.type }));
			} catch {
				// A pruned or unreadable share is not worth failing the page for.
			}
		}
		if (text && !draft) draft = text;
		if (files.length) await attach(files);
		await goto(resolve('/a/[pane]', { pane: detail.paneId }), {
			replace: true,
			reset: false
		});
	}

	async function attach(files: File[]) {
		const picked = files.slice(0, 6 - attachments.length);
		// Shrunk on the phone: six camera photos were thirty megabytes, more
		// than the server's request cap and slow over the tailnet. One at a
		// time, not all at once: six full-size bitmaps decoded together is
		// hundreds of megabytes on a phone, and each thumbnail should appear
		// as it is ready rather than all of them after the last.
		preparing += picked.length;
		for (const file of picked) {
			try {
				const image = file.type.startsWith('image/');
				// Photos are shrunk below the cap; anything else goes as it is, so
				// the server's per-file cap is checked here rather than after the
				// whole upload has crossed the tailnet.
				if (!image && file.size > MAX_ATTACH_BYTES) {
					sendError = `${file.name || 'That file'} is over 15 MB, the most one attachment can be.`;
					continue;
				}
				const shrunk = image ? await shrinkImage(file) : file;
				attachments = [...attachments, shrunk];
				// A preview key that is unique per attachment: a blob URL for a
				// picture, which the row renders, and a plain token for a file.
				previews = [
					...previews,
					image ? URL.createObjectURL(shrunk) : `file:${crypto.randomUUID()}`
				];
			} catch (e) {
				sendError = `Could not read ${file.name || 'that file'}: ${(e as Error).message}`;
			} finally {
				preparing -= 1;
			}
		}
	}

	function removeAt(i: number) {
		URL.revokeObjectURL(previews[i]);
		previews = previews.filter((_, n) => n !== i);
		attachments = attachments.filter((_, n) => n !== i);
	}

	async function toggleWatch() {
		const response = await fetch(`/api/agents/${encodeURIComponent(detail.paneId)}/watch`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ watched: !watched })
		});
		// Re-read rather than assuming: the server owns this flag, and the reload
		// is what makes the pill reflect a rejected or concurrent change.
		if (response.ok) await invalidateAll();
	}

	/**
	 * Reveal older messages, widening the server's read window first when the
	 * buffer is exhausted. Two tiers behind one control: slicing what is already
	 * loaded is instant, and a 16MB transcript yields only ~70 messages in the
	 * default window — far short of the 80 first paint shows, so without the
	 * widening step the control could never appear at all on a long session.
	 */
	async function showEarlier() {
		// Asking for the beginning is not following the end.
		//
		// Without this you get slammed to the bottom. Fling up from the end and
		// your finger leaves the glass while the page is still down there, so
		// `following` is true and the scroll events that would clear it are
		// queued behind a main thread busy laying out the thousands of pixels
		// this just loaded. The ResizeObserver fires on that layout, reads a
		// `following` nobody has had a chance to update, and pins to the end —
		// killing the fling and putting the reader back where they started.
		following = false;
		// The window on a phone; the conversation column on the desktop, where
		// this measured and moved the window regardless and so held nothing.
		const host = scrollHost();
		const height = () => host?.scrollHeight ?? document.body.scrollHeight;
		// Anchor on the distance from the BOTTOM: revealing older messages grows
		// the page upward, and holding scrollY would silently carry the reader
		// hundreds of messages away from where they were reading.
		const fromBottom = height() - scrollTop();
		if (hidden === 0 && detail.hasMore) {
			loadingEarlier = true;
			const next = Math.min(data.megabytes * 4, 64);
			const route = resolve('/a/[pane]', { pane: detail.paneId });
			// Still a resolved app path, just carrying the window — the cast keeps
			// no-navigation-without-resolve enforced everywhere else rather than
			// switching the rule off for the file.
			const target = `${route}?w=${next}` as typeof route;
			await goto(target, { replace: true, reset: false });
		}
		// After the reveal, not before it. `shown` is what decides how much of
		// the loaded transcript is actually in the DOM, so anchoring ahead of it
		// measured a page that had not grown yet and held nothing in place.
		shown += 200;
		await tick();
		const top = height() - fromBottom;
		if (host) host.scrollTop = top;
		else window.scrollTo(0, top);
		// The auto-load observer calls this too, and on a short transcript it
		// fires with the reader at the end. A load that added nothing visible
		// makes the write above a no-op, so no scroll event follows to undo the
		// `false` set on the way in: the Latest button would sit over the end
		// and new turns would stop being followed.
		if (nearBottom()) following = true;
		loadingEarlier = false;
	}

	/**
	 * Reaching the top loads more, rather than asking you to find a button.
	 *
	 * Watched with an IntersectionObserver against whatever is actually
	 * scrolling — the window on a phone, the column on the desktop — and with
	 * a margin, so the read starts before the reader hits the end rather than
	 * after. showEarlier anchors the scroll from the BOTTOM, so each load
	 * leaves the sentinel off screen again; it cannot run away with itself.
	 */
	// The parameter is the breakpoint, taken only so Svelte calls `update` when
	// it changes; the observer reads the new root itself.
	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	function autoEarlier(node: HTMLElement, wide?: boolean) {
		let observer: IntersectionObserver | null = null;
		const attach = () => {
			observer?.disconnect();
			observer = new IntersectionObserver(
				(entries) => {
					if (!entries.some((e) => e.isIntersecting)) return;
					// On first paint the top sentinel can intersect before scrollBottom lands.
					// Loading then silently widens every later refresh from 1 MiB to 4 MiB.
					// Following means the reader is at the live end, not asking for history.
					// `historyScrollIntent` also stops layout shifts during startup from
					// masquerading as a real trip towards the top.
					if (!historyScrollIntent || following || loadingEarlier || !canShowEarlier) return;
					void showEarlier();
				},
				{ root: scrollHost(), rootMargin: '600px 0px 0px 0px' }
			);
			observer.observe(node);
		};
		attach();
		return {
			// The scroll root changes when the window crosses the breakpoint, and
			// an observer keeps the root it was made with.
			update: attach,
			destroy: () => observer?.disconnect()
		};
	}

	/**
	 * Whatever is actually scrolling.
	 *
	 * On the phone that is the window. On desktop the conversation column
	 * scrolls inside itself so the session tree can stay put — which silently
	 * broke stick-to-bottom, because `window.scrollY` never moves there.
	 */
	/**
	 * True while this conversation is the page on screen.
	 *
	 * A scroll queued here can land after you have left. `refresh()` awaits
	 * `invalidateAll()` and then asks for a frame; the burst schedules four
	 * more over two seconds. Navigate away in that window and the callback
	 * still runs — and by then `swipeRoot` is detached, so `scrollHost()`
	 * returns null and the fallback scrolls THE WINDOW, which now belongs to
	 * the agents list. The list ends up at the bottom, having never been
	 * touched by anyone.
	 */
	let live = true;

	/**
	 * Keep heavyweight route invalidation off the input path while keys are
	 * arriving. A quiet pause catches up once; focus starts the guard before
	 * the first character, so a two-second poll cannot land between tap and key.
	 */
	const COMPOSER_QUIET_MS = 600;
	const RESIZE_QUIET_MS = 250;
	let composerQuietUntil = 0;
	let composerQuietTimer: ReturnType<typeof setTimeout> | undefined;
	let resizeQuietUntil = 0;
	let resizeQuietTimer: ReturnType<typeof setTimeout> | undefined;
	let refreshDeferred = false;

	function releaseDeferredRefresh() {
		if (Date.now() < composerQuietUntil || Date.now() < resizeQuietUntil) return;
		if (!refreshDeferred) return;
		refreshDeferred = false;
		refreshGate.call();
	}

	function holdComposerRefresh() {
		composerQuietUntil = Date.now() + COMPOSER_QUIET_MS;
		clearTimeout(composerQuietTimer);
		composerQuietTimer = setTimeout(() => {
			composerQuietUntil = 0;
			releaseDeferredRefresh();
		}, COMPOSER_QUIET_MS);
	}

	function onComposerBlur() {
		clearTimeout(composerQuietTimer);
		composerQuietUntil = 0;
		releaseDeferredRefresh();
	}

	/**
	 * A transcript refresh rebuilt roughly 15,000 DOM nodes in the middle of a
	 * desktop window drag, producing measured 234–260ms main-thread stalls.
	 * Hold that work until the resize stream has been quiet for one short beat.
	 */
	function holdResizeRefresh() {
		if (!wideScreen) return;
		resizeQuietUntil = Date.now() + RESIZE_QUIET_MS;
		clearTimeout(resizeQuietTimer);
		resizeQuietTimer = setTimeout(() => {
			resizeQuietUntil = 0;
			releaseDeferredRefresh();
		}, RESIZE_QUIET_MS);
	}

	function scrollHost(): HTMLElement | null {
		if (!scrollRoot || !scrollRoot.isConnected) return null;
		return getComputedStyle(scrollRoot).overflowY === 'auto' ? scrollRoot : null;
	}

	/**
	 * A scroll WE caused, which must not be read as the reader moving.
	 *
	 * Cleared a frame later: the scroll event lands after the assignment, and
	 * without the flag every automatic scroll looked like a deliberate one.
	 */
	let programmatic = false;

	function scrollBottom() {
		// Nothing to scroll, and the window is somebody else's now.
		if (!live) return;
		// Never under a finger. This is the choke point every automatic scroll
		// goes through, and guarding only the callers left one through:
		// `refresh()` decides whether to pin BEFORE it awaits the network, so a
		// refresh already in flight when the drag started still yanked once.
		// One yank is all it takes — you pull, it snaps back, you pull again.
		if (touching) return;
		const host = scrollHost();
		programmatic = true;
		if (host) host.scrollTop = host.scrollHeight;
		else window.scrollTo({ top: document.body.scrollHeight });
		requestAnimationFrame(() => (programmatic = false));
	}

	/**
	 * The deliberate trip to the end, for the Latest button only.
	 *
	 * Automatic following stays an instant jump: the page is already at the
	 * bottom and animating it would be motion nobody asked for. This is the
	 * other case — a thousand lines up, asking to be taken to the end — where
	 * an instant jump means the screen simply becomes somewhere else.
	 *
	 * `programmatic` is held for the whole glide, not one frame, or the scroll
	 * events it generates read as the reader scrolling up and turn following
	 * back off halfway down.
	 */
	let gliding = 0;
	/**
	 * A glide is running, so nothing else may scroll to the bottom.
	 *
	 * Clicking Latest sets `following`, which unmounts the Latest button — a
	 * layout change, which fires the ResizeObserver below, which calls the
	 * INSTANT `scrollBottom` because following is now true. The glide was being
	 * beaten to the bottom by its own button disappearing, every time.
	 *
	 * The glide re-reads the target each frame, so it already handles content
	 * arriving mid-flight; it does not need the observer's help, only its
	 * silence.
	 */
	let glideActive = $state(false);
	function glideBottom() {
		if (!live) return;
		const host = scrollHost();
		const target = () =>
			host ? host.scrollHeight - host.clientHeight : document.body.scrollHeight - innerHeight;
		const from = scrollTop();
		const distance = target() - from;
		// Already there, or the reader asked for less motion: just be there.
		//
		// The system preference is only the DEFAULT answer. It is read through
		// a desktop portal and can say `reduce` on a machine whose animations
		// are plainly on, which leaves a glide that looks broken rather than
		// switched off and nothing on the page to argue with.
		const motion = prefs.value.motion;
		const still = motion === 'none' || (motion === 'auto' && reduceMotion());
		if (Math.abs(distance) < 8 || still) {
			scrollBottom();
			return;
		}

		cancelAnimationFrame(gliding);
		glideActive = true;
		let origin = from;
		let aim = target();
		let duration = glideDuration(distance);
		let started = performance.now();
		/**
		 * How many times the ground may move before this stops chasing it.
		 *
		 * Scrolling up lazily loads earlier messages, so tapping Latest after
		 * that can triple the document mid-flight — measured: 17,323px to
		 * 49,478px, with the main thread blocked for ~560ms rendering it. The
		 * glide's own clock runs out during that block and it snaps, which is
		 * the "it just jumps" of it.
		 *
		 * Re-aiming alone was not enough, because the DISTANCE changed too: the
		 * curve was still pacing itself for the old, shorter trip. So a target
		 * that has moved materially restarts the glide from where it is now,
		 * with a duration for the journey that is actually left.
		 *
		 * Bounded, because a transcript that keeps growing would otherwise keep
		 * pushing the end away and the glide would never arrive.
		 */
		let rescues = 3;
		/** Where this glide last left the scroller, read back after writing. */
		let written: number | null = null;
		programmatic = true;
		const step = (now: number) => {
			// The reader takes over by touching or by scrolling back up, and a
			// page that has gone must not scroll whatever replaced it. Checked
			// before anything is written, every frame, rescues included: a
			// growing transcript used to restart a glide the reader was fighting.
			if (glideInterrupted({ live, touching, top: scrollTop(), written })) {
				gliding = 0;
				glideActive = false;
				programmatic = false;
				if (live) following = nearBottom();
				return;
			}
			const moved = target();
			if (rescues > 0 && Math.abs(moved - aim) > Math.abs(aim - origin) * 0.25 + 200) {
				rescues -= 1;
				origin = scrollTop();
				aim = moved;
				duration = glideDuration(aim - origin);
				started = now;
			}
			const elapsed = now - started;
			const to = aim;
			const at = glidePosition(origin, to, elapsed, duration);
			if (host) host.scrollTop = at;
			else window.scrollTo(0, at);
			// Read back rather than kept as `at`: the browser rounds and clamps
			// what it is given, and the difference must not look like the reader.
			written = scrollTop();
			if (elapsed < duration) {
				gliding = requestAnimationFrame(step);
				return;
			}
			glideActive = false;
			scrollBottom();
			requestAnimationFrame(() => (programmatic = false));
		};
		gliding = requestAnimationFrame(step);
	}

	function scrollTop(): number {
		return scrollHost()?.scrollTop ?? window.scrollY;
	}

	/** Within `slack` pixels of the end. */
	function nearBottom(slack = 32): boolean {
		const host = scrollHost();
		if (host) return host.scrollTop + host.clientHeight >= host.scrollHeight - slack;
		return window.innerHeight + window.scrollY >= document.body.scrollHeight - slack;
	}

	/**
	 * Whether the reader is following the end.
	 *
	 * INTENT, not geometry. It used to be recomputed from the scroll position
	 * on every event, which made it wrong in both directions: the transcript
	 * growing moves the bottom away without the reader moving at all, so
	 * following flipped off by itself and the jump button appeared while you
	 * were sitting at the end — and the automatic scroll then put you back,
	 * which is the jitter.
	 *
	 * It now changes on two things only: scrolling UP turns it off, and
	 * arriving at the end turns it back on. Everything else — a poll, a new
	 * turn, the keyboard opening, the column being resized — leaves the
	 * reader's decision alone.
	 */
	let following = $state(true);

	// What a self-reload would still lose on this page; see reload-guard.
	// Drafts are not here: they are saved, and the composer says so.
	$effect(() => {
		holdReload('agent-page', attachments.length > 0 || dictating || busy || !following);
		return () => holdReload('agent-page', false);
	});
	let lastTop = 0;
	/** Auto-history only follows a real upward reader scroll, never first-layout geometry. */
	let historyScrollIntent = false;

	function onScroll() {
		const top = scrollTop();
		if (!programmatic && top < lastTop) historyScrollIntent = true;
		following = nextFollowing(following, {
			top,
			lastTop,
			atBottom: nearBottom(),
			programmatic
		});
		lastTop = top;
	}

	$effect(() => {
		const host = scrollHost();
		const target: HTMLElement | Window = host ?? window;
		target.addEventListener('scroll', onScroll, { passive: true });

		// `following` is geometry, and a scroll is only one of the things that
		// changes it. The mobile keyboard opening, a rotation, the desktop
		// column being resized and the transcript growing all move the bottom
		// without any scroll event — which left the Latest button showing while
		// already at the end, pointing at where you were.
		//
		// visualViewport as well as window: the soft keyboard resizes the
		// visual viewport and, on iOS, fires nothing on window at all.
		window.addEventListener('resize', onScroll);
		window.addEventListener('resize', holdResizeRefresh);
		window.visualViewport?.addEventListener('resize', onScroll);
		// The transcript growing is what a new turn looks like to the DOM. While
		// following, that is the moment to stay at the end; while not, it must
		// change nothing at all.
		const observer = new ResizeObserver(() => {
			// Never while a finger is down. On a phone the address bar collapses
			// and expands as you drag, and each of those is a resize — so at the
			// end of a transcript, pulling the chat fired a scroll-to-bottom into
			// the middle of the gesture, over and over. The content fought the
			// thumb, which is the "bugs out" of it.
			if (following && !touching && !glideActive) scrollBottom();
			else if (!touching) onScroll();
		});
		if (scrollRoot) observer.observe(scrollRoot);

		onScroll();
		return () => {
			target.removeEventListener('scroll', onScroll);
			window.removeEventListener('resize', onScroll);
			window.removeEventListener('resize', holdResizeRefresh);
			window.visualViewport?.removeEventListener('resize', onScroll);
			clearTimeout(resizeQuietTimer);
			resizeQuietTimer = undefined;
			resizeQuietUntil = 0;
			observer.disconnect();
		};
	});

	/** A load stuck past this (a request hung on a dropped link) is overtaken, as before. */
	const REFRESH_STUCK_MS = 10_000;
	/**
	 * One at a time. SvelteKit throws away a load that a newer `invalidateAll`
	 * overtook, so on a link slower than the gap between triggers every load
	 * was dropped and the page sat on old data — an answered question included.
	 */
	const refreshPane = oneAtATime({
		run: refreshOnce,
		again: () => refreshGate.call(),
		stuckMs: REFRESH_STUCK_MS
	});
	// Untracked: an effect calls this, and must not run again on every new detail.
	const refresh = () => refreshPane(untrack(() => detail.paneId));

	/** Refresh from the server; keep the view pinned to the bottom unless the
	 *  reader has deliberately scrolled up. */
	async function refreshOnce(held: () => boolean) {
		// Yield one paint before starting the expensive route load. A window
		// resize or the first composer key queued in this frame gets to raise its
		// quiet guard before a transcript rebuild has already become unstoppable.
		await new Promise<void>((resolveFrame) => requestAnimationFrame(() => resolveFrame()));
		// A hidden tab pauses frames, so refreshes that overtook one another all
		// resume at once when it comes back: only the newest goes on to load.
		if (!live || !held()) return;
		if (Date.now() < composerQuietUntil || Date.now() < resizeQuietUntil) {
			refreshDeferred = true;
			return;
		}
		refreshDeferred = false;
		// This page mounts before its route navigation settles. Starting an
		// invalidateAll here keeps that navigation open forever, so the global
		// loading bar never finishes. The event/poll path will refresh again.
		if (navigating.to) return;
		// Never yank the page out from under a copy: re-rendering destroys
		// an active selection, and lifting an error out of a transcript is
		// a core phone use.
		if ((window.getSelection()?.toString().length ?? 0) > 0) return;
		// `following`, not the geometry at this instant: a reader parked a
		// couple of hundred pixels up was inside the old 160px slack and got
		// dragged back down by the next poll.
		const pinned = following;
		const refreshStarted = performance.now();
		const startedAt = Date.now();
		await invalidateAll();
		// Offline, the load hands back the old detail: that is not a fresh read.
		if (!data.offline) freshAt = Math.max(freshAt, startedAt);
		clientTrace(
			'refresh',
			{ ms: Math.round(performance.now() - refreshStarted), status: detail.status },
			pickerKey
		);
		// A 304 preserves the detail object's identity, so effects do not retry a lost mark.
		if (live) markRead();
		if (pinned && !glideActive) requestAnimationFrame(scrollBottom);
	}

	onMount(() => {
		draftStore = createSessionDraftStore(localStorage);
		draftPaneId = detail.paneId;
		draft = draftStore.load(draftPaneId);
		const flushDraft = () => draftStore?.flush();
		addEventListener('pagehide', flushDraft);
		live = true;
		hydrated = true;
		void claimShared();
		scrollBottom();
		store.start();
		document.addEventListener('visibilitychange', onVisibility);
		schedulePoll();
		return () => {
			// Before anything else: a frame already requested cannot be
			// cancelled from here, but it can be made harmless.
			live = false;
			// The glide is a frame loop of its own. Cancelled here; its step
			// checks `live` as well, for a frame already handed to the browser.
			cancelAnimationFrame(gliding);
			store.stop();
			refreshGate.cancel();
			clearTimeout(poll);
			clearTimeout(composerQuietTimer);
			for (const timer of burst) clearTimeout(timer);
			draftStore?.flush();
			removeEventListener('pagehide', flushDraft);
			document.removeEventListener('visibilitychange', onVisibility);
			// Leaving mid-sentence must not keep the microphone open for a page
			// that no longer exists.
			stopDictation();
		};
	});

	// Only this pane's projected state can change this transcript. An estate
	// event for another pane used to reload the full current transcript too.
	const currentAgentRevision = $derived.by(() => {
		const agent = store.agents.find((candidate) => candidate.paneId === detail.paneId);
		if (!agent) return '';
		return [
			agent.seq,
			agent.status,
			agent.preview ?? '',
			agent.picker?.question ?? '',
			agent.menu ?? '',
			...(agent.statusRows ?? [])
		].join('\u0000');
	});
	const refreshGate = throttleTrailing(() => void refresh(), 300);
	$effect(() => {
		if (currentAgentRevision) refreshGate.call();
	});

	/**
	 * herdr sends no event for a dialog drawn in place — a slash-command menu
	 * on an idle pane, pi's question under "working" — and the list only
	 * changes when a state does. Only the screen shows it, so the open
	 * conversation is polled while the page is in front: every two seconds
	 * at rest, and in a quick burst after anything this page sent, which is
	 * exactly when a menu is about to paint.
	 */
	const POLL_MS = 2_000;
	const BURST_MS = [350, 800, 1_400, 2_200];
	let poll: ReturnType<typeof setTimeout> | undefined;
	let burst: ReturnType<typeof setTimeout>[] = [];

	/**
	 * The screen box follows its bottom edge, where the prompt and footer
	 * are, unless the reader has scrolled up inside it to look at something.
	 */
	let screenBox = $state<HTMLDivElement | undefined>();
	let screenPinned = true;
	let screenProgrammatic = false;
	function onScreenScroll() {
		if (!screenBox || screenProgrammatic) return;
		screenPinned = screenBox.scrollTop + screenBox.clientHeight >= screenBox.scrollHeight - 24;
	}
	function scrollScreenBottom() {
		const box = screenBox;
		if (!box) return;
		screenProgrammatic = true;
		box.scrollTop = box.scrollHeight;
		requestAnimationFrame(() => {
			if (box && screenPinned) box.scrollTop = box.scrollHeight;
			requestAnimationFrame(() => {
				screenProgrammatic = false;
			});
		});
	}
	$effect(() => {
		void detail.screenTail;
		if (screenPinned) scrollScreenBottom();
	});
	$effect(() => {
		const box = screenBox;
		if (!box) return;
		const observer = new ResizeObserver(() => {
			if (screenPinned) scrollScreenBottom();
		});
		observer.observe(box);
		return () => observer.disconnect();
	});

	function openControls(scrollIntoStart = false) {
		showControls = true;
		prefs.set('keyStrip', 'always');
		screenPinned = true;
		requestAnimationFrame(() => {
			scrollScreenBottom();
			if (screenBox) {
				screenBox.scrollIntoView({
					block: scrollIntoStart ? 'start' : 'nearest',
					behavior: 'smooth'
				});
			}
		});
	}
	function toggleControls() {
		if (showControls) {
			showControls = false;
			prefs.set('keyStrip', 'peek');
		} else {
			openControls(false);
		}
	}

	function schedulePoll() {
		clearTimeout(poll);
		poll = setTimeout(() => {
			if (document.visibilityState === 'visible') refreshGate.call();
			schedulePoll();
		}, POLL_MS);
	}

	// Switching to a different agent resets the tail and re-pins. Guarded by
	// VALUE, not object identity — every SSE refresh produces a new detail
	// object, and without the guard this effect yanked the reader to the
	// bottom on every poll while they were scrolled up reading history.
	let currentPane = $state('');
	$effect(() => {
		if (detail.paneId === currentPane) return;
		currentPane = detail.paneId;
		shown = TAIL;
		scrollback = null;
		following = true;
		screenPinned = true;
		historyScrollIntent = false;
		requestAnimationFrame(scrollBottom);
	});

	/**
	 * Tell the server what has been seen. The inbox's unread dot reads the
	 * server's read-state, fanned out over SSE to every device, so a purely
	 * local record cleared nothing. Fire-and-forget: a lost mark only leaves
	 * a dot on until the next look.
	 */
	let marked: { paneId: string; seq: number; scope: string } | null = null;
	function markRead() {
		if (document.visibilityState !== 'visible') return;
		const { paneId, seq } = detail;
		const scope = detail.readScope ?? '';
		if (marked?.paneId === paneId && marked.seq === seq && marked.scope === scope) return;
		const attempted = { paneId, seq, scope };
		marked = attempted;
		fetch('/api/read-state', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(attempted)
		})
			.then((response) => {
				if (!response.ok) {
					if (marked === attempted) marked = null;
					console.warn(`read-state refused: ${response.status}`);
				}
			})
			.catch((e: unknown) => {
				if (marked === attempted) marked = null;
				console.warn('read-state failed', e);
			});
	}

	// On arrival, and again each time the pane's seq advances while the page
	// is in front; a seq that moved while the phone was locked is caught by
	// the visibilitychange listener instead.
	$effect(() => {
		void detail.paneId;
		void detail.seq;
		markRead();
	});

	/** The server's `{message}` for a failed call, or a status-bearing fallback. */
	async function failure(response: Response, what: string): Promise<Error> {
		const body = (await response.json().catch(() => null)) as { message?: string } | null;
		return new Error(body?.message ?? `${what} failed: ${response.status}`);
	}

	/**
	 * What to say when a call failed. A fetch that got no HTTP answer rejects
	 * with the browser's own text ("Failed to fetch"), which names nothing, and
	 * no answer is not proof that nothing was delivered.
	 */
	function failureText(e: unknown, what: string): string {
		return e instanceof TypeError
			? `bordr gave no answer for that ${what}. It may or may not have landed, so look before doing it again.`
			: (e as Error).message;
	}

	/** Snapshot-rendered agents have no transcript to page through — pull
	 *  more of the terminal's own scrollback instead of showing one screen. */
	async function loadScrollback(lines: number) {
		loadingBack = true;
		scrollbackError = null;
		try {
			const r = await fetch(
				`/api/agents/${encodeURIComponent(detail.paneId)}/read?lines=${lines}&ansi=1`
			);
			if (!r.ok) throw await failure(r, 'read');
			const body: unknown = await r.json();
			const text =
				typeof body === 'object' && body !== null && 'text' in body ? body.text : undefined;
			if (typeof text !== 'string') throw new Error('the read endpoint sent no text');
			scrollback = text;
			scrollbackLines = lines;
		} catch (e) {
			// Whatever was on screen stays; say why nothing changed.
			scrollbackError = (e as Error).message;
		}
		loadingBack = false;
	}

	/** Something was just sent: a menu, a follow-up dialogue (Claude's
	 *  cache-invalidation confirm) or a reply is about to paint, and no
	 *  event will announce it — look now and a few more times shortly after. */
	function refreshSoon(immediate = true) {
		for (const timer of burst) clearTimeout(timer);
		if (immediate) refreshGate.call();
		burst = BURST_MS.map((ms) => setTimeout(() => refreshGate.call(), ms));
	}

	/**
	 * A write-in row the reader tapped, waiting for what they type.
	 *
	 * "Type something." is not an answer, it is a place to put one. Tapping it
	 * used to select and confirm it straight away, which submitted the field
	 * empty. Now the tap points the composer at the row, and Send carries the
	 * text to the answer route, which types it into that row and confirms.
	 */
	let writeIn = $state<(TerminalAnswerTarget & { label: string }) | null>(null);
	let draftNeedsSourceChoice = $state(false);
	$effect(() => {
		const target = writeIn;
		if (
			target &&
			(target.paneId !== detail.paneId ||
				target.scope !== (detail.readScope ?? '') ||
				target.dialog !== pickerKey ||
				!detail.picker?.options.some((o) => o.index === target.index && o.writeIn))
		) {
			// Keep the text, but do not turn a cancelled answer into raw typing on the new source.
			if (target.scope !== (detail.readScope ?? '')) draftNeedsSourceChoice = Boolean(draft.trim());
			writeIn = null;
		}
	});
	$effect(() => {
		// Re-raised on a pane change too, after the per-pane reset above wipes it.
		void pickerPane;
		if (!draft.trim()) draftNeedsSourceChoice = false;
		else if (draftNeedsSourceChoice)
			uncertain =
				'The pane target changed. Choose its write-in option again, or clear the old draft.';
	});

	function restoreTerminalDraft(paneId: string, text: string, scope = detail.readScope ?? '') {
		const restored = draftStore?.restore(paneId, text) ?? text;
		if (detail.paneId === paneId) {
			draft = restored;
			if (scope !== (detail.readScope ?? '')) draftNeedsSourceChoice = true;
		}
	}

	function startWriteIn(option: { index: number; label: string }) {
		draftNeedsSourceChoice = false;
		writeIn = {
			index: option.index,
			label: option.label,
			paneId: detail.paneId,
			scope: detail.readScope ?? '',
			dialog: pickerKey
		};
		uncertain = null;
		(terminalInput ?? textarea)?.focus();
	}

	/** Resolves to whether the answer left, so a write-in draft survives one that did not. */
	async function answer(
		index: number,
		text?: string,
		submit = false,
		target?: TerminalAnswerTarget,
		queued = false
	): Promise<boolean> {
		const paneId = target?.paneId ?? detail.paneId;
		const scope = target?.scope ?? detail.readScope ?? '';
		// A tap on another box while one is still going out is kept, not dropped:
		// ticks are relative key presses, so they go one after another in order.
		// Only behind an answer on this pane: nothing else (typing into a question,
		// an answer on a pane just left) drains the queue afterwards.
		if (
			busy &&
			answeringPane === paneId &&
			!target &&
			!submit &&
			text === undefined &&
			index >= 0 &&
			detail.picker?.multi &&
			detail.picker.options.find((o) => o.index === index)?.checked !== undefined &&
			paneId === detail.paneId
		) {
			const dialog = pickerIdentity(detail.picker);
			const tick = tickKey(paneId, dialog, index);
			const chose = detail.picker.options.find((o) => o.index === index);
			pendingTicks = withTick(
				pendingTicks,
				tick,
				!shownChecked(pendingTicks, tick, chose?.checked === true)
			);
			holds.hold(tick);
			tickQueue = [...tickQueue, { paneId, dialog, index }];
			return false;
		}
		if (
			busy ||
			paneId !== detail.paneId ||
			(target && (target.dialog !== pickerKey || scope !== (detail.readScope ?? '')))
		)
			return false;
		busy = true;
		sendingIndex = index;
		answeringPane = paneId;
		uncertain = null;
		// A failed attempt's "Nothing was sent" must not sit over one that goes out.
		sendError = null;
		let ok = false;

		/**
		 * An answer is a turn you took, so it becomes a bubble like anything
		 * else you send.
		 *
		 * Without it, answering was the one action in the app that left no
		 * trace: the card vanished the moment the server confirmed it, and
		 * until the harness wrote the selection into its transcript — which can
		 * be a while — there was nothing on screen saying what you had chosen,
		 * or that you had chosen at all.
		 *
		 * The same row the composer uses, so it carries the same ticks and
		 * retires the same way: on the transcript showing it, or on the grace
		 * period once the agent settles.
		 */
		const picker = detail.picker;
		const dialog = pickerIdentity(picker);
		const chose = picker?.options.find((o) => o.index === index);
		// A checkbox tick is not a turn: the question is still open and Submit
		// is what answers it, so ticking gets no bubble. Null matches no row, so
		// the retire and confirm paths below leave the list alone.
		const echo = echoesAnswer(picker) ? ++pendingSeq : null;
		// A checkbox flips on the spot. Taken back below if the send does not go.
		const tick =
			picker?.multi && !submit && text === undefined && index >= 0 && chose?.checked !== undefined
				? tickKey(paneId, dialog, index)
				: null;
		if (tick) {
			if (!queued)
				pendingTicks = withTick(
					pendingTicks,
					tick,
					!shownChecked(pendingTicks, tick, chose?.checked === true)
				);
			// A queued tap's guess has waited out the send before it: restart its
			// lapse now its own send is going out.
			holds.hold(tick);
		}
		if (echo !== null) {
			// Gone at the tap. On a slow link the reply is seconds away and a card
			// that sits there untouched reads as a dead button. Every way the send
			// can fail clears this in `finally`, which puts the card back.
			sendingKey = heldKey(picker, detail.agent);
			sendingPaneId = paneId;
			sendingScope = scope;
			const echoText = text ?? chose?.label ?? String(index);
			pendingSends = [
				...pendingSends,
				{
					id: echo,
					text: echoText,
					question: picker?.question ?? '',
					at: Date.now(),
					seen: seenIn(echoText, transcriptPrompts(detail.messages)),
					window: data.megabytes,
					state: 'sending'
				}
			];
			requestAnimationFrame(scrollBottom);
		}

		const tapped = performance.now();
		clientTrace('tap', { index, submit, text: text !== undefined }, dialog);
		try {
			const r = await track(() =>
				fetch(`/api/agents/${encodeURIComponent(paneId)}/answer`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(
						submit ? { submit: true, dialog, scope } : { index, text, dialog, scope }
					)
				})
			);
			const body = (await r.json().catch(() => null)) as {
				outcome?: string;
				chose?: string;
				message?: string;
			} | null;
			clientTrace(
				'reply',
				{
					ms: Math.round(performance.now() - tapped),
					status: r.status,
					outcome: body?.outcome
				},
				dialog
			);
			if (detail.paneId !== paneId) {
				if (echo !== null) {
					if (r.ok) acknowledgePending(paneId, echo, { state: 'queued', deliveredAt: Date.now() });
					else removeStoredPending(paneId, echo);
				}
				// Taps queued on the pane we left must never land on the one we are on now.
				dropQueuedTicks(drainTicks(tickQueue, paneId, null));
				return r.ok;
			}
			// Never silently pretend: if the screen did not confirm the
			// selection, say so and let the user look — do not auto-retry,
			// which could answer twice. A refusal ("option 4 is not on
			// screen") is different again and carries the server's reason.
			if (!r.ok) {
				if (tick) pendingTicks = withoutTick(pendingTicks, tick);
				// Refused: take the echo back, or the screen would claim an answer
				// that never left.
				pendingSends = pendingSends.filter((p) => p.id !== echo);
				uncertain = body?.message ?? `Could not answer (${r.status}).`;
			} else if (body?.outcome === 'unknown') {
				ok = true;
				// Sent, but unconfirmed. The echo stays — something did leave —
				// and the warning says it could not be verified.
				pendingSends = pendingSends.map((p) =>
					p.id === echo ? { ...p, state: 'queued' as const, deliveredAt: Date.now() } : p
				);
				uncertain = `Sent "${body.chose}" but could not confirm it landed — check before sending again.`;
			} else {
				ok = true;
				pendingSends = pendingSends.map((p) =>
					p.id === echo ? { ...p, state: 'queued' as const, deliveredAt: Date.now() } : p
				);
				// The server checked the screen and the menu moved. Retire the card
				// now rather than letting it sit there looking unanswered until the
				// next read catches up — unless it was a checkbox, whose card must
				// stay up with its Submit button while the rest are ticked.
				if (holdsAnswer(picker, body?.outcome)) {
					answeredKey = heldKey(picker, detail.agent);
					answeredPaneId = paneId;
					answeredScope = scope;
					answeredAt = Date.now();
					now = answeredAt;
				}
			}
		} catch (e) {
			if (tick) pendingTicks = withoutTick(pendingTicks, tick);
			if (echo !== null) removeStoredPending(paneId, echo);
			if (detail.paneId === paneId) {
				pendingSends = pendingSends.filter((p) => p.id !== echo);
				uncertain =
					e instanceof TypeError
						? failureText(e, 'answer')
						: `Delivery could not be verified: ${(e as Error).message}. Check before sending again.`;
			}
		} finally {
			busy = false;
			sendingIndex = -1;
			answeringPane = '';
			sendingKey = '';
			sendingPaneId = '';
			sendingScope = '';
		}
		refreshSoon();
		// The send has settled: the lapse runs from now, not from the tap, so a
		// slow send is not undone while it is still in flight.
		if (tick && ok) holds.hold(tick);
		// A failed tick ends the run: what is left was a guess on top of it. Only
		// a tap made on this pane and this question goes next.
		const drained = drainTicks(tickQueue, paneId, ok ? pickerIdentity(detail.picker) : null);
		dropQueuedTicks(drained);
		for (const q of drained.queue) holds.hold(tickKey(q.paneId, q.dialog, q.index));
		if (drained.next) void answer(drained.next.index, undefined, false, undefined, true);
		return ok;
	}

	function dropQueuedTicks(drained: ReturnType<typeof drainTicks>) {
		tickQueue = drained.queue;
		for (const q of drained.dropped) {
			const key = tickKey(q.paneId, q.dialog, q.index);
			holds.release(key);
			pendingTicks = withoutTick(pendingTicks, key);
		}
	}

	/** Resolves to whether herdr took the keys; a refusal shows up as `sendError`. */
	async function sendKeys(keys: string[], paneId = detail.paneId): Promise<boolean> {
		sendError = null;
		try {
			const r = await track(() =>
				fetch(`/api/agents/${encodeURIComponent(paneId)}/keys`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ keys })
				})
			);
			if (!r.ok) throw await failure(r, 'keys');
			return true;
		} catch (e) {
			if (detail.paneId === paneId) sendError = failureText(e, 'key press');
			return false;
		} finally {
			refreshSoon();
		}
	}

	/** Arrow presses must reach the terminal in order, even on a fast repeat. */
	let pickerKeyQueue: Promise<unknown> = Promise.resolve();
	const pickerPane = $derived(detail.paneId);

	function ownsPickerKey(target: EventTarget | null, key: string): boolean {
		if (!(target instanceof Element)) return false;
		const editable = target.closest('input, textarea, select, [contenteditable="true"]');
		if (editable) {
			// Claude leaves focus in the composer when its picker appears. An empty
			// composer must therefore behave like the terminal: arrows, digits and
			// Enter drive the question. Once the user has typed anything it becomes
			// text again, and none of those keys may steal or submit their draft.
			return editable !== textarea || draft.length > 0 || writeIn !== null;
		}
		// A focused button or link owns Enter, or the global handler and its native
		// click both fire.
		return (
			Boolean(target.closest('summary, [role=slider], [role=separator], [aria-label^="Resize"]')) ||
			(key === 'Enter' && Boolean(target.closest('button, a')))
		);
	}

	/**
	 * A desktop already has a keyboard, so a visible picker should act like the
	 * terminal it mirrors. Do not steal keys from the composer or from a sheet
	 * over the conversation: digits there are text, not an answer.
	 */
	$effect(() => {
		const originPane = pickerPane;
		const originScope = detail.readScope ?? '';
		const originDialog = pickerKey;
		if (
			!wideScreen ||
			!originDialog ||
			askHidden ||
			treeOpen ||
			showNewAgent ||
			controlling ||
			worktrees ||
			openSubAgent
		)
			return;
		let active = true;
		const valid = () =>
			active &&
			detail.paneId === originPane &&
			(detail.readScope ?? '') === originScope &&
			pickerKey === originDialog &&
			!askHidden;
		const onPickerKey = (event: KeyboardEvent) => {
			if (
				event.defaultPrevented ||
				event.isComposing ||
				event.metaKey ||
				event.ctrlKey ||
				event.altKey ||
				ownsPickerKey(event.target, event.key) ||
				busy ||
				!detail.picker
			)
				return;
			const shortcut = pickerShortcut(event.key, detail.picker);
			if (!shortcut) return;
			event.preventDefault();
			if (event.repeat && shortcut.kind !== 'key') return;
			pickerKeyQueue = pickerKeyQueue
				.then(async () => {
					if (!valid()) return;
					if (shortcut.kind === 'key') {
						if (!(await sendKeys([shortcut.key], originPane))) active = false;
						return;
					}
					// Arrows finish first. Never confirm an index read before their POSTs.
					// A read, not the answer: however it fails (no reply, a refusal, a
					// body cut short) nothing has been sent. A question already left behind
					// keeps its body unread: the queue is shared, so waiting on it would
					// hold up the next pane's keys.
					const fresh = await fetch(`/api/agents/${encodeURIComponent(originPane)}`)
						.then((response) =>
							response.ok && valid() ? (response.json() as Promise<typeof detail>) : null
						)
						.catch(() => null);
					if (!fresh) {
						if (valid()) sendError = 'Could not read the question again. Nothing was sent.';
						return;
					}
					if (
						!valid() ||
						(fresh.readScope ?? '') !== originScope ||
						pickerIdentity(fresh.picker) !== originDialog
					)
						return;
					const option = fresh.picker?.options.find((o) =>
						shortcut.kind === 'confirm' ? o.selected : o.index === shortcut.index
					);
					if (!option) return;
					if (option.writeIn) startWriteIn(option);
					else
						await answer(option.index, undefined, false, {
							paneId: originPane,
							scope: originScope,
							dialog: originDialog,
							index: option.index
						});
				})
				.catch((e) => {
					if (valid()) sendError = failureText(e, 'answer');
				});
		};
		window.addEventListener('keydown', onPickerKey, true);
		return () => {
			active = false;
			window.removeEventListener('keydown', onPickerKey, true);
		};
	});

	const KEY_STRIP: Array<{ k: string; l: string }> = [
		{ k: 'esc', l: 'esc' },
		{ k: 'tab', l: 'tab' },
		// The harness's own mode switch. Claude Code cycles auto-accept and
		// plan behind Shift+Tab and says so in its status line; there was no
		// way to reach it from a phone at all.
		{ k: 'shift+tab', l: '⇧⇥' },
		{ k: 'up', l: '↑' },
		{ k: 'down', l: '↓' },
		{ k: 'left', l: '←' },
		{ k: 'right', l: '→' },
		{ k: 'space', l: '␣' },
		{ k: 'enter', l: '⏎' }
	];

	function tapKey(key: string) {
		// The flash and buzz are press feedback, so they stay immediate; a key
		// herdr refuses then shows up as the inline error rather than as silence.
		navigator.vibrate?.(30);
		flashKey = key;
		setTimeout(() => (flashKey = ''), 120);
		void sendKeys([key]);
	}

	const TOO_LARGE =
		"Too large for the server's request limit. Raise BODY_SIZE_LIMIT in .env (README) or send fewer or smaller files.";

	/**
	 * What the composer just typed into a question, so the hint can say so.
	 * Cleared on the next send or when the question goes.
	 */
	let typedInto = $state(false);

	/**
	 * Your own words, into a question that is on screen.
	 *
	 * herdr refuses `agent.prompt` while a pane is blocked — rightly: a prompt
	 * is a whole new turn, and the harness is sitting on a keystroke. So the
	 * composer already offered "Or type a reply…" and then failed with
	 * "agent w3:p1 is blocked and requires interactive input", which is a
	 * promise the code did not keep.
	 *
	 * It now types the characters into the pane, exactly as a keyboard would,
	 * and stops there. Enter is deliberately NOT sent: inside somebody else's
	 * picker, Enter means "take the highlighted option", so pressing it after
	 * typing would answer something other than what was typed. The key strip
	 * has ⏎ for when it looks right — and the harness's own footer says what
	 * else is available, Claude Code's `n to add notes` among them.
	 */
	async function typeIntoQuestion(paneId: string, text: string): Promise<boolean> {
		try {
			const sent = await track(() =>
				fetch(`/api/agents/${encodeURIComponent(paneId)}/type`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ text })
				})
			);
			if (!sent.ok) throw await failure(sent, 'type');
			return true;
		} catch (e) {
			if (detail.paneId === paneId) sendError = failureText(e, 'typing');
			return false;
		}
	}

	async function sendTerminalAnswer(target: TerminalAnswerTarget, text: string): Promise<boolean> {
		if (dictating) stopDictation();
		const ok = await answer(target.index, text, false, target);
		if (
			ok &&
			writeIn?.paneId === target.paneId &&
			writeIn.dialog === target.dialog &&
			writeIn.scope === target.scope &&
			writeIn.index === target.index
		)
			writeIn = null;
		return ok;
	}

	/** A password: typed as keystrokes then Enter, never a turn, never kept. */
	async function sendSecret() {
		const text = secretValue;
		if (busy || !text) return;
		const paneId = detail.paneId;
		secretValue = '';
		busy = true;
		sendError = null;
		if (await typeIntoQuestion(paneId, text)) await sendKeys(['enter'], paneId);
		busy = false;
		refreshSoon();
	}

	async function send() {
		if (composerMasked) return sendSecret();
		if (busy || (!draft.trim() && attachments.length === 0)) return;
		if (draftNeedsSourceChoice) {
			uncertain =
				'The pane target changed. Choose its write-in option again, or clear the old draft.';
			return;
		}
		if (dictating) stopDictation();
		// The answer for the write-in row the reader tapped: typed into THAT row
		// and confirmed by the answer route, not typed at whatever the question
		// happens to have highlighted.
		if (writeIn && detail.picker && attachments.length === 0) {
			const target = writeIn;
			const text = draft.trim();
			const paneId = target.paneId;
			draftStore?.clear(paneId);
			draft = '';
			writeIn = null;
			if (!(await answer(target.index, text, false, target))) {
				const restored = draftStore?.restore(paneId, text) ?? text;
				if (detail.paneId === paneId) {
					draft = restored;
					if ((detail.readScope ?? '') === target.scope) writeIn = target;
					else draftNeedsSourceChoice = Boolean(restored.trim());
				}
			}
			return;
		}
		const paneId = detail.paneId;
		// Sending ends dictation: a still-listening engine would otherwise keep
		// writing the next sentence into the emptied composer. The mic is one
		// tap away if there is more to say.
		if (dictating) stopDictation();
		busy = true;
		sendError = null;
		typedInto = false;

		// A question is on screen: these are keystrokes, not a turn. No
		// optimistic bubble either — nothing has been said yet.
		if (detail.picker && attachments.length === 0) {
			const text = draft;
			draftStore?.clear(paneId);
			draft = '';
			const typed = await typeIntoQuestion(paneId, text);
			if (!typed) restoreTerminalDraft(paneId, text);
			if (typed && detail.paneId === paneId) typedInto = true;
			busy = false;
			refreshSoon();
			return;
		}

		// Echo before the request, not after it. The composer empties and the
		// bubble appears on the tap; if the send is refused, both are put back
		// exactly as they were.
		const text = draft;
		const hadAttachments = attachments.length > 0;
		const command = hadAttachments ? null : slashCommandName(text);
		const optimistic = text.trim() ? ++pendingSeq : 0;
		if (optimistic) {
			pendingSends = [
				...pendingSends,
				{
					id: optimistic,
					text,
					at: Date.now(),
					seen: seenIn(text, transcriptPrompts(detail.messages)),
					window: data.megabytes,
					state: 'sending',
					...(command && { command })
				}
			];
			draftStore?.clear(paneId);
			draft = '';
			following = true;
			requestAnimationFrame(scrollBottom);
		}

		try {
			if (hadAttachments) {
				const form = new FormData();
				for (const file of attachments) form.append('file', file);
				form.append('text', text);
				let sent: Response;
				try {
					sent = await fetch(`/api/agents/${encodeURIComponent(paneId)}/image`, {
						method: 'POST',
						body: form
					});
				} catch {
					// The adapter drops an oversize body before SvelteKit runs, which
					// the browser reports as a failed fetch rather than a status. A
					// small upload failing the same way is the connection, not the cap.
					const bytes = attachments.reduce((sum, file) => sum + file.size, 0);
					if (!navigator.onLine || bytes < 512 * 1024) {
						throw new Error('Upload failed before the server answered. Check the connection.');
					}
					throw new Error(TOO_LARGE);
				}
				// Same reason there is no JSON body to read on a 413.
				if (sent.status === 413) throw new Error(TOO_LARGE);
				if (!sent.ok) throw await failure(sent, 'upload');
				const body = (await sent.json().catch(() => null)) as { at?: unknown } | null;
				if (optimistic) acknowledgePending(paneId, optimistic, receivedAt(body));
				clearAttachments();
			} else {
				// Null when the connection dropped before any answer came back. The
				// request may have reached herdr with only the reply lost, so that
				// is the same doubt as a 504 below and not a failed send.
				const sent = await fetch(`/api/agents/${encodeURIComponent(paneId)}/prompt`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ text })
				}).catch(() => null);
				// Herdr took it but has not confirmed it: it may still land, so the
				// bubble stays as unconfirmed and the draft is not handed back to
				// be sent twice.
				if ((!sent || sent.status === 504) && optimistic) {
					acknowledgePending(paneId, optimistic, { state: 'unconfirmed' });
					// The warning sits with the live rows, which scrollback hides. Another
					// pane's scrollback is left as its reader has it.
					if (detail.paneId === paneId) scrollback = null;
				} else {
					if (!sent) throw new TypeError('no answer');
					if (!sent.ok) throw await failure(sent, 'send');
					const body = (await sent.json().catch(() => null)) as {
						command?: { name?: string; message?: string } | null;
						at?: unknown;
					} | null;
					if (optimistic)
						acknowledgePending(paneId, optimistic, {
							...receivedAt(body),
							state: body?.command ? 'accepted' : 'queued',
							...(body?.command?.message && { receipt: body.command.message })
						});
				}
			}
		} catch (e) {
			if (optimistic) {
				removeStoredPending(paneId, optimistic);
				const restored = draftStore?.restore(paneId, text) ?? text;
				if (detail.paneId === paneId) {
					sendError = failureText(e, 'message');
					pendingSends = pendingSends.filter((p) => p.id !== optimistic);
					draft = restored;
				}
			} else if (detail.paneId === paneId) {
				sendError = failureText(e, 'message');
			}
		}
		busy = false;
		await invalidateAll();
		if (following) requestAnimationFrame(scrollBottom);
		// The invalidate above is the immediate read; keep only the later burst.
		refreshSoon(false);
	}

	/**
	 * Enter inserts a newline by default and the modifier sends; the pref
	 * flips which is which. A multi-line prompt is the common case on a phone,
	 * so losing the newline key to "send" would be the worse default.
	 */
	function onKeydown(event: KeyboardEvent) {
		// A desktop picker handles its terminal keys during capture. Do not turn
		// its Enter into an empty composer send as the event reaches the textarea.
		if (event.defaultPrevented) return;
		// Bordr owns the slash popup because a complete `agent.prompt` never
		// exposes Pi's character-by-character completer. Match its useful keys.
		if (slashQuery && suggestions.length > 0) {
			if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
				event.preventDefault();
				moveCommand(event.key === 'ArrowDown' ? 1 : -1);
				return;
			}
			if (event.key === 'Tab' && !event.shiftKey && selectedCommand) {
				event.preventDefault();
				pickCommand(selectedCommand);
				return;
			}
		}

		if (event.key !== 'Enter') return;
		const modifier = event.metaKey || event.ctrlKey;
		const shouldSend = prefs.value.enterSends ? !event.shiftKey && !modifier : modifier;
		if (!shouldSend) return;
		event.preventDefault();
		void send();
	}

	async function stop() {
		if (stopping) return;
		stopping = true;
		try {
			await sendKeys(['esc']);
		} finally {
			stopping = false;
		}
	}

	// --- swipe between agents -------------------------------------------------
	let scrollRoot = $state<HTMLElement | undefined>(undefined);
	let swipeRoot = $state<HTMLElement | undefined>(undefined);
	let startX = 0;
	let startY = 0;
	let tracking = false;

	/**
	 * Listeners are attached imperatively rather than as `ontouchstart` on the
	 * element: a plain <div> carrying touch handlers is an a11y violation, and
	 * these can be passive, which keeps them off the scroll critical path.
	 */
	$effect(() => {
		const root = swipeRoot;
		if (!root) return;
		root.addEventListener('touchstart', onTouchStart, { passive: true });
		root.addEventListener('touchmove', onTouchMove, { passive: true });
		root.addEventListener('touchend', onTouchEnd, { passive: true });
		// The system can take a gesture away — the back swipe, a notification
		// pulled down — and that never reaches touchend. Without this the flag
		// stayed set and the transcript stopped following for good.
		root.addEventListener('touchcancel', onTouchCancel, { passive: true });
		return () => {
			root.removeEventListener('touchstart', onTouchStart);
			root.removeEventListener('touchmove', onTouchMove);
			root.removeEventListener('touchend', onTouchEnd);
			root.removeEventListener('touchcancel', onTouchCancel);
		};
	});

	/**
	 * Every pane of the current tab, reported by the tab bar.
	 *
	 * A swipe walks the current tab's panes and then carries on into the rest
	 * of the fleet. Tabs used to REPLACE the list rather than sit inside it,
	 * which made a multi-pane tab a cul-de-sac: nothing outside it could be
	 * reached by the gesture at all. `swipeSequence` weaves the two together.
	 */
	let tabSiblings = $state<string[]>([]);
	let navigationTree = $state<import('#lib/types.js').WorkspaceNode[]>([]);
	const swipeOrder = $derived(
		swipeSequence(
			order,
			onMachine(navigationTree, activeMachine(store.agents, prefs.value.machineFilter))
		)
	);

	function paneControlTarget(paneId: string): ControlTarget {
		const machine = paneId.includes('~') ? paneId.slice(0, paneId.indexOf('~')) : '';
		const panes = navigationTree.flatMap((workspace) => workspace.tabs.flatMap((tab) => tab.panes));
		const canSwap = panes.some((pane) => {
			const candidateMachine = pane.paneId.includes('~')
				? pane.paneId.slice(0, pane.paneId.indexOf('~'))
				: '';
			return candidateMachine === machine && pane.focused && pane.paneId !== paneId;
		});
		const pane = panes.find((candidate) => candidate.paneId === paneId);
		if (pane) {
			return {
				scope: 'pane',
				id: paneId,
				label: pane.title || pane.paneId,
				canSwap
			};
		}
		return {
			scope: 'pane',
			id: paneId,
			label: paneId === detail.paneId ? detail.title || paneId : paneId,
			canSwap
		};
	}

	function openPaneMenu(event: MouseEvent, paneId: string, protectContent = false) {
		if (protectContent) {
			const target = event.target as HTMLElement;
			if (target.closest('a, button, input, textarea, select, pre, code, [contenteditable="true"]'))
				return;
		}
		openResourceMenu(paneControlTarget(paneId), event);
	}

	/**
	 * The pane a swipe is currently heading towards, as a card under this one.
	 *
	 * From the list the app already has, not a fetch: a title, a harness and a
	 * status are enough to know whether this is the one you meant before you
	 * let go of it. Null until a drag has a direction.
	 */
	const revealing = $derived.by(() => {
		if (!dragging || Math.abs(dragX) < 4) return null;
		// The card and the committed destination use the same optional inversion;
		// dragX itself stays physical so the transcript follows the finger.
		const to = dragTarget(
			swipeOrder,
			detail.paneId,
			swipeNavigationDelta(dragX, prefs.value.swipeInverted)
		);
		if (!to) return null;
		return (
			store.agents.find((a) => a.paneId === to) ?? {
				paneId: to,
				title: to,
				agent: '',
				status: 'unknown' as AgentStatus
			}
		);
	});

	/**
	 * How far the transcript is dragged, in px, while a finger is down.
	 *
	 * The content follows at a third of the distance: enough that the gesture
	 * is clearly doing something, damped enough that it reads as resistance
	 * rather than as the page coming loose. Null means no gesture is running
	 * and the transition can take over.
	 */
	let dragX = $state(0);
	let dragging = $state(false);
	let leaving = $state(false);

	/**
	 * A finger is on the transcript.
	 *
	 * Set for ANY touch, not only a tracked swipe: the point is to keep the
	 * automatic scroll off the screen while somebody is moving it by hand,
	 * whatever they turn out to be doing.
	 */
	let touching = $state(false);

	function onTouchStart(event: TouchEvent) {
		touching = true;
		const touch = event.touches[0];
		if (!touch || event.touches.length > 1 || !prefs.value.swipeAgents) {
			tracking = false;
			return;
		}
		// A tool block or the screen peek scrolls sideways; it owns the gesture.
		//
		// And neither edge is ours: the phone reserves both for its own back and
		// forward. Refusing here rather than at the end of the gesture is the
		// difference between doing nothing and dragging the whole transcript
		// across the screen before admitting the swipe was never ours.
		tracking =
			!(swipeRoot && inHorizontalScroller(event.target, swipeRoot)) &&
			!inEdgeZone(touch.clientX, window.innerWidth);
		startX = touch.clientX;
		startY = touch.clientY;
		dragX = 0;
		leaving = false;
	}

	function onTouchMove(event: TouchEvent) {
		if (!tracking) return;
		const touch = event.touches[0];
		if (!touch) return;
		const dx = touch.clientX - startX;
		const dy = touch.clientY - startY;
		// Only follow once the gesture has committed to being horizontal, or
		// every scroll down a long transcript would wobble the page sideways.
		if (!dragging && (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.5)) return;
		dragging = true;
		// Two thirds where there IS somewhere to go, a third where there is not.
		//
		// The damping was resistance — "this moves, but not freely". That is the
		// right feel at the end of the deck, where the gesture cannot do
		// anything; it is the wrong one in the middle, where the drag has to
		// open a gap wide enough to actually read the card underneath before
		// deciding to let go.
		dragX =
			dx *
			(dragTarget(swipeOrder, detail.paneId, swipeNavigationDelta(dx, prefs.value.swipeInverted))
				? 0.66
				: 0.33);
	}

	function onTouchCancel() {
		touching = false;
		dragging = false;
		dragX = 0;
	}

	async function onTouchEnd(event: TouchEvent) {
		// Cleared here rather than after the swipe work below, which awaits: a
		// gesture that navigates must not leave the next page thinking a finger
		// is still down.
		touching = false;
		const wasDragging = dragging;
		dragging = false;
		if (!tracking) {
			dragX = 0;
			return;
		}
		tracking = false;
		const touch = event.changedTouches[0];
		if (!touch) {
			dragX = 0;
			return;
		}
		const physicalDx = touch.clientX - startX;
		const direction = decideSwipe(
			swipeNavigationDelta(physicalDx, prefs.value.swipeInverted),
			touch.clientY - startY,
			startX,
			window.innerWidth
		);
		const pane = direction ? neighbourPane(swipeOrder, detail.paneId, direction) : null;
		if (!pane) {
			// Nowhere to go: spring back, which is the answer to "what did that
			// do?" — better than the content simply snapping straight.
			dragX = 0;
			return;
		}
		navigator.vibrate?.(20);
		if (wasDragging) {
			// Carry the drag off the edge it was heading for, then land the new
			// pane from the other side. Without this the content jumped from
			// wherever the finger left it back to centre, which read as a glitch.
			leaving = true;
			dragX = physicalDx > 0 ? window.innerWidth : -window.innerWidth;
			await new Promise((r) => setTimeout(r, 140));
		}
		// REPLACE, never push: swiping is moving along one list, not walking
		// deeper into it. Pushing meant that after five swipes the phone's back
		// gesture had to retrace all five before the agent list reappeared.
		// Back now always returns to where you came from; left swipe is how you
		// go to the previous agent.
		await goto(resolve('/a/[pane]', { pane }), { replace: true });
		// Land from the opposite edge, then release to centre on the next frame.
		dragX = physicalDx > 0 ? -window.innerWidth / 3 : window.innerWidth / 3;
		leaving = false;
		requestAnimationFrame(() => requestAnimationFrame(() => (dragX = 0)));
	}
</script>

{#snippet uncertainBanner()}
	{#if uncertain}
		<p
			role="status"
			class="mb-3 flex items-start gap-2 rounded-[10px] border border-blocked-edge bg-blocked-surface px-3 py-2.5 text-[12.5px] text-blocked-ink"
		>
			<span class="font-mono" aria-hidden="true">!</span>
			<span class="min-w-0 flex-1">{uncertain}</span>
			<button class="shrink-0 underline" onclick={() => (uncertain = null)}>Dismiss</button>
		</p>
	{/if}
{/snippet}

{#snippet errorBanner()}
	{#if sendError}
		<p
			role="status"
			class="mb-2 rounded-[10px] bg-danger-bg px-3 py-2 text-[12.5px] text-danger-ink"
		>
			{sendError}
		</p>
	{/if}
{/snippet}

<svelte:head><title>{detail.title || detail.paneId} · bordr</title></svelte:head>

{#snippet headerTitle()}
	<span class="block truncate text-[15px] font-semibold">{detail.title || detail.paneId}</span>
	<!--
		Two rows, not one wrapping one: WHAT this pane is, then WHERE it is.

		One line could not hold both. Truncating it dropped whatever came last —
		the workspace and the 3/14 position simply vanished. Letting it wrap
		instead put the position on a third line whenever the branch was long,
		so the height moved about as you walked between panes. Splitting it by
		meaning is stable at two rows and each row has the full width to itself.
	-->
	<!--
		Clipped, not pushed. Every chip on this row is short and is `shrink-0`
		because none of them reads truncated — so when the row finally runs out
		of width, something has to give, and it is the row rather than the page.
		Without this the header pushed the whole document sideways the moment
		anything else joined the left of it.
	-->
	<span
		class="flex min-w-0 items-center gap-x-1 overflow-hidden font-mono text-[10.5px] text-muted"
	>
		<StatusMark status={detail.status} size={10} />
		{#if prefs.value.statusIndicators !== 'text'}
			<span class="shrink-0 {STATUS_INK[detail.status] ?? 'text-faint'}">{detail.status}</span>
		{/if}
		<!--
			The harness goes WITH the model, and the model is on the row below —
			so when there is a model to show, the mark has gone down to sit beside
			it and this row does not repeat it.

			That way round because of the room. This column is squeezed between
			the brand and the actions: measured on a phone it is 56px at 360 and
			126px at 430, and "claude-opus-5 high" is about 110px. Moving the
			model up here would have clipped it; moving the mark down costs the
			full-width row 14px.

			The mark alone when marks are on. Spelling "claude" out cost 60px of a
			178px row on a phone — a third of it — to repeat what the mark beside
			it and the title above it both already say.
		-->
		{#if !modelLine.model}
			<span class="shrink-0 text-faint">·</span>
			<span class="shrink-0 {harnessText(detail.agent)}"
				>{#if prefs.value.harnessIcons}<HarnessMark
						agent={detail.agent}
					/>{:else}{detail.agent}{/if}</span
			>
		{/if}
		{#if detail.workspaceLabel}
			<span class="shrink-0 text-faint">·</span>
			<span class="truncate">{detail.workspaceLabel}</span>
		{/if}
		{#if position >= 0 && order.length > 1}
			<span class="shrink-0 text-faint">·</span>
			<span class="shrink-0">{position + 1}/{order.length}</span>
		{/if}
	</span>
{/snippet}

<!--
	Where the work is, on its own full-width row.

	It cannot live in `middle`: that column is squeezed between the brand and
	the actions and measures about 178px on a phone, which truncated the branch
	to `feat/rich-tra…`. The caller passes this only when there is something to
	say, so a shell pane outside a repository keeps a single-line header rather
	than growing an empty row.
-->
{#snippet headerLocation()}
	<!-- Clips rather than pushing the page, same as the row above it. -->
	<span class="flex min-w-0 items-center gap-x-1 overflow-hidden font-mono text-[10.5px]">
		<!--
			The harness and its model, first and together: the mark says which
			harness, the model says which model of it, and a row apart you had to
			assemble that yourself. This is the row with the room — the one above
			is 56px wide on a 360px phone.

			Both keep their width where everything else here gives way. The path
			and the branch can be recognised cut short; "Opus" is a different
			model from "Opus 5", so this one cannot.
		-->
		{#if modelLine.model}
			<span class="shrink-0 {harnessText(detail.agent)}"
				>{#if prefs.value.harnessIcons}<HarnessMark
						agent={detail.agent}
					/>{:else}{detail.agent}{/if}</span
			>
			<span class="shrink-0 text-working">{modelLine.model}</span>
			{#if modelLine.effort}
				<span class="shrink-0 text-faint">{modelLine.effort}</span>
			{/if}
			{#if detail.cwd || detail.branch}<span class="shrink-0 text-faint">·</span>{/if}
		{/if}
		{#if detail.cwd && !(layout.tight && detail.branch)}
			<!--
				The path is short after collapseHome and is the half you orient
				by, so it keeps its width and the branch gives way first. max-w
				still catches a pathological one rather than letting it push the
				branch off the row entirely.

				It stands down on a phone when there is a branch, because five
				chips do not fit: measured at 390px the row is 234px and wanted
				270px, and the branch had already given up every pixel it had —
				rendering as a git glyph with no name after it. The branch names
				the repository too, and it is the half that changes.
			-->
			<span class="max-w-[60%] shrink-0 truncate text-path" title={detail.cwd}
				>{collapseHome(detail.cwd)}</span
			>
		{/if}
		{#if detail.branch}
			{#if detail.cwd && !(layout.tight && detail.branch)}<span class="shrink-0 text-faint">·</span
				>{/if}
			<!--
				The name and the arrows are one thing, so they are one target: at
				10.5px the branch alone is a thin thing to hit with a thumb, and
				the counts are what you are usually chasing when you tap it.
			-->
			{#snippet gitState()}
				<!-- min-w-0 is what lets a flex item shrink below its own text at all. -->
				<span class="min-w-0 truncate text-branch">&#xe0a0; {detail.branch}</span>
				<!-- The counts never truncate: a half-shown ↑1 would read as ↑ nothing. -->
				{#if detail.ahead}<span class="shrink-0 text-muted">&uarr;{detail.ahead}</span>{/if}
				{#if detail.behind}<span class="shrink-0 text-muted">&darr;{detail.behind}</span>{/if}
			{/snippet}
			{#if detail.branchUrl}
				<!--
					A new tab, not this one: bordr is installed to the home screen,
					and navigating it away to GitHub leaves no way back to the
					agent you were reading.
				-->
				<a
					class="flex min-w-0 items-center gap-x-1 underline decoration-branch/40 decoration-dotted underline-offset-[3px] active:decoration-branch"
					href={detail.branchUrl}
					target="_blank"
					rel="noopener noreferrer"
					title="{detail.branch} on GitHub">{@render gitState()}</a
				>
			{:else}
				<span class="flex min-w-0 items-center gap-x-1" title={detail.branch}
					>{@render gitState()}</span
				>
			{/if}
			<!--
				The pull request sits with the branch, because it is the question
				you were asking the branch: is it up, and did it pass.

				Its own link, not folded into the branch's: they go to different
				pages, and a branch chip that sometimes lands on a pull request
				is a chip you stop trusting. Never truncated — half a number is a
				different pull request.
			-->
			{#if detail.pull && prefs.value.headerPull !== 'off'}
				<span class="shrink-0 text-faint">·</span>
				<a
					class="flex shrink-0 items-center gap-x-1 underline decoration-branch/40 decoration-dotted underline-offset-[3px] active:decoration-branch"
					href={detail.pull.url}
					target="_blank"
					rel="noopener noreferrer"
					title="Pull request #{detail.pull.number}{detail.pull.draft ? ' (draft)' : ''} · {detail
						.pull.state}{prefs.value.headerPull === 'checks'
						? ` · checks ${detail.pull.checks}`
						: ''}"
				>
					<span class={PULL_INK[detail.pull.state] ?? 'text-muted'}
						>#{detail.pull.number}{detail.pull.draft ? ' draft' : ''}</span
					>
					{#if prefs.value.headerPull === 'checks' && detail.pull.checks !== 'none'}
						<!--
							A glyph AND its word would be the same thing twice on the
							row with the least room. The colour is not the message —
							it cannot be, for anyone who cannot see it — so the mark
							differs in shape as well: a tick, a cross, a half-circle.
						-->
						<span class={CHECK_INK[detail.pull.checks]} aria-label="checks {detail.pull.checks}"
							>{CHECK_MARK[detail.pull.checks]}</span
						>
					{/if}
				</a>
			{/if}
		{/if}
	</span>
{/snippet}

{#snippet headerActions()}
	<!--
		The tools switch, when it has been moved off the transcript. Up here it is
		a state you set once, rather than a link you re-find at the bottom of a
		growing conversation.
	-->
	{#if (wideScreen || prefs.value.workControl === 'header') && toolCount > 0 && !layout.tight}
		<button
			class="zm-header flex h-9 shrink-0 items-center rounded-full border px-3 text-[12px] {showTools
				? 'border-working-halo bg-working-bg text-working'
				: 'border-edge text-muted'}"
			aria-label={showTools ? 'Hide tools' : 'Show tools'}
			aria-pressed={showTools}
			onclick={() => {
				showTools = !showTools;
				prefs.set('showWork', showTools);
			}}
		>
			tools {toolCount}
		</button>
	{/if}
	{#if wideScreen}
		<button
			class="zm-header flex h-9 shrink-0 items-center rounded-full border px-3 text-[12px] {prefs
				.value.showThinking
				? 'border-working-halo bg-working-bg text-working'
				: 'border-edge text-muted'}"
			aria-label={prefs.value.showThinking ? 'Hide thinking' : 'Show thinking'}
			aria-pressed={prefs.value.showThinking}
			onclick={() => prefs.set('showThinking', !prefs.value.showThinking)}
		>
			thinking {thinkingCount}
		</button>
	{/if}
	{#if detail.status === 'working'}
		<button
			class="zm-header flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-edge px-3 text-[13px] font-medium disabled:opacity-50"
			disabled={stopping}
			onclick={stop}
		>
			{#if stopping}
				<Spinner size={12} label="Stopping" />
			{:else}
				<span
					class="h-2 w-2 rounded-full bg-status-working ring-[3px] ring-status-working-halo"
					aria-hidden="true"
				></span>
			{/if}
			Stop
		</button>
	{/if}
	<!--
		herdr's own controls for this pane and its tab: put it on the
		terminal's screen, name it, close it. Everything bordr drove until
		now was the AGENT — the workspace around it was read-only.
	-->
	<button
		class="zm-header flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-edge text-faint"
		aria-label="Pane and tab controls"
		onclick={() => {
			contextControlTarget = null;
			controlIntent = null;
			controlling = true;
		}}
	>
		<span class="text-[17px] leading-none">&#x22EF;</span>
	</button>
	{#if !layout.tight}
		<!--
			Secondary toggles move into the ⋯ sheet on a narrow screen. Measured on a
			430px phone: the row's controls take 365px of it and the pane's own
			title is left with 13 pixels — at 360 and 320 it gets none at all.
			The title is the one thing there you cannot work out from anything
			else, so a toggle you set once gives way to it.
		-->
		<button
			class="zm-header flex h-9 w-9 shrink-0 items-center justify-center rounded-full border {watched
				? 'border-blocked-edge bg-blocked-bg text-blocked-ink'
				: 'border-edge text-faint'}"
			aria-label={watched ? 'Stop notifying on done' : 'Notify on every done'}
			aria-pressed={watched}
			onclick={toggleWatch}
		>
			<Icon name="bell" size={17} />
		</button>
	{/if}
{/snippet}

<!-- The focused terminal used when this pane's normal view mode calls for it. -->
{#snippet liveTerminal()}
	<div data-viewport-terminal-body class="flex min-h-0 flex-1 flex-col">
		<PaneTerminal
			paneId={detail.paneId}
			scope={detail.readScope ?? ''}
			needsSourceChoice={draftNeedsSourceChoice}
			agent={detail.agent}
			ask={detail.picker && detail.picker.options.length > 0 && !askHidden ? pickerCard : undefined}
			suggestion={detail.suggestion ?? ''}
			bind:draft
			mono={prefs.value.monoSize}
			{dictating}
			{busy}
			onkeys={sendKeys}
			dialog={pickerKey}
			{writeIn}
			onsubmit={sendTerminalAnswer}
			onrestore={restoreTerminalDraft}
			bind:input={terminalInput}
			onmic={speechSupported ? toggleDictation : undefined}
		/>
	</div>
{/snippet}

{#snippet conversation()}
	<div class="flex min-h-dvh flex-col lg:h-full lg:min-h-0 lg:flex-1" bind:this={swipeRoot}>
		<header data-viewport-header class="sticky top-0 z-10 border-b border-hairline bg-page">
			{#if !wideScreen}
				{@render paneHeader()}
			{/if}

			<!--
				The pane strip is what the split itself already is, so it appears
				only where the split is not being drawn.
			-->
			<WorkspaceTabs
				visible={showChrome(prefs.value.tabStrip, touchPoints())}
				ontree={(tree) => (navigationTree = tree)}
				current={detail.paneId}
				panes={!(wideScreen && splitLayout)}
				onselect={(paneId) => void openSplitPane(paneId)}
				oncontext={(target, event) => openResourceMenu(target, event)}
				onsiblings={(list) => (tabSiblings = list)}
			/>

			<!--
				Sub-agents this session has spawned.
				A Task call used to say an agent had been dispatched and nothing
				more — whether it was still going, what it found, whether it
				failed, none of it was reachable. Each has its own transcript, so
				each of these opens one.
			-->
			<!--
				Only while something is WORKING. A row that exists to say "+4 done"
				is 37px of a 179px header spent on a count — measured on a phone,
				where the header was already 22% of the screen. The finished ones
				move to the controls sheet, which is where things you might want
				rather than things happening now belong.
			-->
			{#if strip !== 'off' && shownSubs.length > 0}
				<div class="flex items-center gap-1.5 overflow-x-auto border-b border-hairline px-2 py-1.5">
					<span class="shrink-0 font-mono text-[10px] tracking-[.06em] text-faint uppercase"
						>agents</span
					>
					{#each workflows as [runId, run] (runId)}
						<span
							class="flex shrink-0 items-center gap-1.5 rounded-full border border-edge bg-chip px-2.5 py-1 text-[11.5px]"
							title="Claude Code workflow {runId}"
						>
							<span class="font-mono text-faint"
								>{run.termination
									? `run ${run.termination} · results missing`
									: 'awaiting results'}</span
							>
							<span class="max-w-[10rem] truncate font-mono text-status-working">{run.name}</span>
							<span class="font-mono text-[10px] text-faint">{run.done}/{run.total}</span>
						</span>
					{/each}
					{#each shownSubs as sub (sub.id)}
						<button
							class="flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] transition-colors hover:bg-chip {sub.done
								? 'border-hairline opacity-60'
								: 'border-edge'}"
							onclick={() => (openSub = sub.id)}
							title={sub.description || sub.agentType}
						>
							<!--
								A running agent is marked as one. Without it the only difference
								between working and long finished was an entry count that stops
								moving, which you have to watch to notice.
							-->
							{#if !sub.done && sub.workflow}
								<span class="font-mono text-[10px] text-faint">no result recorded</span>
							{:else if !sub.done}<Spinner size={11} label="running" />{/if}
							<span class="font-mono {sub.done ? 'text-muted' : 'text-status-working'}"
								>{sub.agentType}</span
							>
							<span class="max-w-[9rem] truncate text-muted">{sub.description}</span>
							<span class="font-mono text-[10px] text-faint">{sub.entries}</span>
						</button>
					{/each}
					{#if finished.length > 0 && strip !== 'all'}
						<button
							class="shrink-0 rounded-full px-2 py-1 font-mono text-[10.5px] text-faint"
							onclick={() => (showFinished = !showFinished)}
							aria-expanded={showFinished}
						>
							{showFinished ? 'hide' : `+${finished.length} done`}
						</button>
					{/if}
				</div>
			{/if}

			<!--
				Terminal mode lifts the footer off the screen itself, so the page's
				own copy would be the same rows twice.
			-->
			{#if detail.statusLines.length > 0 && prefs.value.statusPosition === 'header' && !terminalView}
				<StatusBlock
					rows={statusRows}
					agent={detail.agent}
					open={statusOpen}
					ontoggle={() => (statusOpen = !statusOpen)}
				/>
			{/if}
		</header>

		{#if terminalView}
			<!--
				Both banners render here as well as in the transcript view. They
				used to live only in the {:else} branch, so in terminal mode a
				refused keypress (409/503) and "sent but could not confirm it
				landed" were both invisible — the screen simply did not respond.
			-->
			<div class="mx-auto w-full px-4 pt-3 {widths}">
				{#if detail.statusDiagnostic}<p class="text-xs text-muted">
						{detail.statusDiagnostic}
					</p>{/if}
				{@render uncertainBanner()}
				{@render errorBanner()}
			</div>
			<!--
				Terminal mode: the pane exactly as the machine draws it, with a
				prompt line under it. The transcript view is the one that
				interprets; this one shows.
			-->
			{@render liveTerminal()}
		{:else}
			<!--
				The TRANSCRIPT moves, not the scroll container: the header above is
				`sticky` inside that container, and a transform on an ancestor of a
				sticky element makes it a containing block and the stickiness stops
				working. Moving only this leaves the header and the composer put,
				which also reads better — the chrome stays and the content slides
				under it.
			-->
			{#if revealing}
				<!--
					The pane the swipe is heading for, showing through the gap the
					transcript leaves as it slides — a card under the top of the deck
					rather than a screen that arrives with no warning.

					Sized to the gap, not to itself. A fixed-width card is mostly BEHIND
					the transcript for the first half of the drag, so the only part
					visible is whatever happens to be right-aligned in it — measured at
					a 145px gap: the title hidden, the word "idle" showing on its own.
					Growing with the gap means the whole of it is always readable, and
					the card widens as the deck opens, which is what a deck does.

					`pointer-events-none` because the finger is on the transcript above
					it: this is scenery, not a target.
				-->
				<div
					class="pointer-events-none fixed top-1/2 z-0 -translate-y-1/2 {dragX < 0
						? 'right-2'
						: 'left-2'}"
					style="width:{Math.min(260, Math.max(0, Math.abs(dragX) - 16))}px; opacity:{Math.min(
						1,
						Math.abs(dragX) / 70
					)}"
					aria-hidden="true"
				>
					<span class="block rounded-xl border border-edge bg-card px-3 py-2.5 shadow-lg">
						<span class="flex items-baseline gap-2">
							<span class="min-w-0 flex-1 truncate text-[14px] font-medium"
								>{agentTitle(revealing.title, '', revealing.paneId, revealing.agent)}</span
							>
							<span
								class="shrink-0 font-mono text-[10px] {STATUS_INK[revealing.status] ??
									'text-faint'}">{revealing.status}</span
							>
						</span>
						{#if revealing.agent}
							<span
								class="mt-0.5 block truncate font-mono text-[11px] {harnessText(revealing.agent)}"
								>{revealing.agent}</span
							>
						{/if}
					</span>
				</div>
			{/if}
			<!--
				The scroller is the transcript, not the whole pane.

				With the composer inside it, the scrollbar ran the full height of the
				window and its last stretch sat behind the composer — a track you
				cannot grab, pointing at content that is not there. The composer is a
				sibling below this now, so the bar ends where the transcript does.

				Only at `lg`. A phone scrolls the window, which is what keeps the URL
				bar collapsing and the keyboard handling working.
			-->
			<div class="flex flex-1 flex-col lg:min-h-0 lg:overflow-y-auto" bind:this={scrollRoot}>
				<main
					data-viewport-content
					class="relative mx-auto w-full flex-1 px-4 pt-3 pb-2 lg:mx-0 lg:px-6 {widths} {dragging
						? 'bg-page'
						: ''} {dragging || leaving
						? ''
						: 'transition-transform duration-200 ease-out motion-reduce:transition-none'} {leaving
						? 'transition-all duration-150 ease-in'
						: ''}"
					style="transform: translate3d({dragX}px, 0, 0); {leaving ? 'opacity:0' : ''}"
					data-swiping={dragging ? 'true' : undefined}
				>
					{#if detail.degraded !== 'none'}
						<p class="mb-3 flex items-center gap-2 text-[12px] text-muted">
							<span class="min-w-0 flex-1">
								{detail.degradedMessage}
							</span>
							<button
								class="shrink-0 text-working"
								disabled={loadingBack}
								onclick={() => loadScrollback(scrollbackLines)}
							>
								{loadingBack
									? 'Loading…'
									: scrollback === null
										? 'Load scrollback'
										: 'Reload scrollback'}
							</button>
						</p>
					{/if}

					{#if scrollbackError}
						<p
							role="status"
							class="mb-3 rounded-[10px] bg-danger-bg px-3 py-2 text-[12.5px] text-danger-ink"
						>
							{scrollbackError}
						</p>
					{/if}

					{#if detail.statusDiagnostic}<p class="text-xs text-muted">
							{detail.statusDiagnostic}
						</p>{/if}
					{@render uncertainBanner()}

					{#if canShowEarlier}
						<div use:autoEarlier={wideScreen} class="mb-3 flex justify-center">
							<button
								class="rounded-full border border-edge px-3 py-1.5 text-[11.5px] text-muted disabled:opacity-50"
								disabled={loadingEarlier}
								onclick={showEarlier}
							>
								{#if loadingEarlier}
									Reading further back…
								{:else if hidden > 0}
									Show earlier ({hidden} more)
								{:else}
									Load earlier from disk
								{/if}
							</button>
						</div>
					{/if}

					<div class="transcript-rows flex flex-col gap-3 text-[14.5px] leading-[1.5]">
						{#if scrollback !== null}
							<div
								use:termGrid
								class="term overflow-x-auto rounded-lg border border-hairline bg-card px-3 py-2.5 text-body"
								style="font-size: {prefs.value.monoSize}px"
							>
								{#each scrollback.split('\n') as line, i (i)}
									<!--
									Safe: ansiToHtml escapes every HTML metacharacter in the payload
									and emits only <span style="…"> wrappers for SGR colour — proven
									by the escaping cases in src/lib/ansi.test.ts. Terminal output is
									untrusted, which is exactly why it is escaped rather than trusted.
								-->
									<!-- eslint-disable svelte/no-at-html-tags -->
									<div class="whitespace-pre">{@html ansiToHtml(line, true) || '&nbsp;'}</div>
								{/each}
							</div>
							<div class="flex justify-center gap-2">
								<button
									class="rounded-full border border-edge px-3 py-1.5 text-[11.5px] text-muted"
									disabled={loadingBack}
									onclick={() => loadScrollback(scrollbackLines + 400)}
								>
									Load more ({scrollbackLines} lines shown)
								</button>
								<!-- Scrollback is a still photograph; this is the way back to the live view. -->
								<button
									class="rounded-full border border-edge px-3 py-1.5 text-[11.5px] text-working"
									onclick={() => {
										scrollback = null;
										following = true;
										requestAnimationFrame(scrollBottom);
									}}
								>
									Back to live view
								</button>
							</div>
						{:else}
							{#each rows as row (row.key)}
								{#if row.kind === 'pending'}
									{@const sent = row.sent}
									<!--
										`sent.at`: the queue is keyed by text, and a record from before
										this send is an earlier message with the same words.
									-->
									{@const verdict = queueVerdict(sent.text, detail.queue ?? [], sent.at)}
									{@const held =
										sent.state !== 'sending' && sent.state !== 'unconfirmed' && verdict === 'taken'}
									{@const tick = sent.state === 'sending' ? 'sending' : held ? 'read' : 'sent'}
									{#if sent.state === 'unconfirmed'}
										<div class="rounded border border-hairline p-3" role="status">
											<p>Delivery unconfirmed — check the conversation before sending again.</p>
											<pre class="whitespace-pre-wrap">{sent.text}</pre>
											<button
												type="button"
												onclick={() => {
													draft = draftStore?.restore(detail.paneId, sent.text) ?? sent.text;
													pendingSends = pendingSends.filter((p) => p.id !== sent.id);
												}}>Restore draft</button
											>
										</div>
									{:else if sent.command}
										<div class="flex justify-center">
											<span
												role="status"
												class="rounded-full border border-hairline bg-card px-3 py-1 font-mono text-[11px] {sent.state ===
												'sending'
													? 'text-working'
													: 'text-muted'}"
											>
												{sent.state === 'sending'
													? `Running /${sent.command}…`
													: (sent.receipt ?? `✓ /${sent.command} accepted`)}
											</span>
										</div>
									{:else if prefs.value.bubbles}
										<div class="flex justify-end {tight(row.run)}">
											<Bubble
												mine
												run={row.run}
												border={userBorder}
												fill={userFill}
												fillGradient={gradient}
												fillEnd={userEnd}
												tail={prefs.value.bubbleTails}
												width={prefs.value.bubbleBorderWidth}
												ink={userInk}
												extra="max-w-[85%] {sent.state === 'sending' ? 'sending' : 'opacity-60'}"
											>
												{#if sent.question}
													<!--
													The question, above the answer it belongs to. Quiet and
													smaller: the answer is what you said, the question is
													only there so it still makes sense once the card that
													asked it has gone.
												-->
													<span
														class="mb-1 block border-l-2 border-current/25 pl-2 text-[12.5px] opacity-70"
														>{sent.question}</span
													>
												{/if}<span class="whitespace-pre-wrap">{sent.text.trimEnd()}</span>
												{#snippet meta()}
													<BubbleMeta at={sent.at} run={row.run} state={tick} />
												{/snippet}
											</Bubble>
										</div>
									{:else}
										<div class="flex gap-2 opacity-60">
											<span
												class="shrink-0 font-mono text-[13px] leading-[1.7] text-working"
												aria-hidden="true">›</span
											>
											<span
												class="min-w-0 flex-1 font-medium [overflow-wrap:anywhere] whitespace-pre-wrap"
											>
												{#if sent.question}<span class="block text-[12.5px] font-normal text-muted"
														>{sent.question}</span
													>{/if}{sent.text.trimEnd()}
											</span>
											<BubbleMeta at={sent.at} run={row.run} state={tick} row />
										</div>
									{/if}
								{:else if row.kind === 'tools'}
									<!--
									A folded run of consecutive calls. One row, opened on demand —
									the transcript keeps the shape of the conversation and the
									work is still one tap away.

									Guarded by showTools like every other tool row. Folding is about
									how the tools are PRESENTED; the toggle is about whether they are
									shown at all, and a group that ignored it put tool rows back on
									screen for anyone who had turned them off.
								-->
									<!--
									The kind check stays pure so the {:else} below still narrows to
									a message row; the toggle is checked inside it.
								-->
									{#if showTools}
										<details class="group" use:toolGroupDisclosure={`${detail.paneId}:${row.key}`}>
											<summary
												class="flex cursor-pointer items-baseline gap-2 rounded-lg px-2 py-1.5 font-mono text-[11.5px] text-muted transition-colors hover:bg-chip/60"
												onclick={(event) => toggleToolGroup(event, `${detail.paneId}:${row.key}`)}
											>
												<span
													class="shrink-0 self-center text-faint transition-transform group-open:rotate-90 motion-reduce:transition-none"
													aria-hidden="true">▸</span
												>
												<span class="min-w-0 flex-1 truncate">
													{#each row.tally as t, i (t.name)}{#if i > 0}<span class="mx-1 text-faint"
																>·</span
															>{/if}<span class="text-faint">{t.n}</span>&nbsp;{t.name}{/each}
												</span>
											</summary>
											<div class="pl-2">
												<MessageBlocks
													blocks={row.blocks}
													mono={prefs.value.monoSize}
													showTools
													scope={`${detail.paneId}:${row.key}`}
												/>
											</div>
										</details>
									{/if}
								{:else}
									{@const message = row.message}
									{#if message.role === 'system'}
										<div class="flex justify-center">
											<span
												class="rounded-full border border-hairline bg-card px-3 py-1 font-mono text-[11px] text-muted"
												>{message.text}</span
											>
										</div>
									{:else if message.role === 'user'}
										{#if prefs.value.bubbles}
											<div class="flex justify-end {tight(row.run)}">
												<Bubble
													mine
													run={row.run}
													border={userBorder}
													fill={userFill}
													fillGradient={gradient}
													fillEnd={userEnd}
													tail={prefs.value.bubbleTails}
													width={prefs.value.bubbleBorderWidth}
													ink={userInk}
													extra="max-w-[85%]"
												>
													<MessageBlocks
														blocks={message.blocks ?? []}
														mono={prefs.value.monoSize}
														scope={`${detail.paneId}:${row.key}`}
														plain
													/>
													{#snippet meta()}
														<BubbleMeta at={message.at ?? 0} run={row.run} state="read" />
													{/snippet}
												</Bubble>
											</div>
										{:else}
											<div class="flex gap-2 {tight(row.run)}">
												<span
													class="shrink-0 font-mono text-[13px] leading-[1.7] text-working"
													aria-hidden="true">›</span
												>
												<span class="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">
													<MessageBlocks
														blocks={message.blocks ?? []}
														mono={prefs.value.monoSize}
														scope={`${detail.paneId}:${row.key}`}
														plain
													/>
												</span>
												<BubbleMeta at={message.at ?? 0} run={row.run} state="read" row />
											</div>
										{/if}
									{:else if message.text || prose(message).length > 0 || hasTodoPlan(message.blocks) || optionalWorkVisible(message)}
										<!--
										A turn that is only tool calls has nothing to show while the
										work is hidden; rendering the prefix anyway left a column of
										bare dots separated by empty space.

										`prose` and not just `message.text`: a turn can carry an image
										and no words — a file sent to the phone is exactly that — and
										`text` is empty for it, so the whole row was being skipped and
										the picture went with it whenever the work was hidden. An
										image is something the agent SAID, not work it did.
									-->
										<div class="flex gap-2 {tight(row.run)} {row.thinkingJoin ? '-mt-2' : ''}">
											{#if !prefs.value.bubbles}
												<span
													class="shrink-0 font-mono text-[13px] leading-[1.7] {harnessText(
														detail.agent
													)}"
													aria-hidden="true">·</span
												>
											{/if}
											<div class="min-w-0 flex-1">
												{#if prefs.value.bubbles}
													{@const segments = messageSegments(message.blocks)}
													{#each segments as segment, segmentIndex (segmentIndex)}
														{#if segment.kind === 'prose'}
															<Bubble
																run={bubbleRun(row.run, segments, segmentIndex)}
																border={agentBorder}
																fill={agentFill}
																fillGradient={gradient}
																fillEnd={agentEnd}
																tail={prefs.value.bubbleTails}
																width={prefs.value.bubbleBorderWidth}
																ink={agentInk}
																extra="max-w-[92%] block"
															>
																<MessageBlocks
																	blocks={segment.blocks}
																	mono={prefs.value.monoSize}
																	scope={`${detail.paneId}:${row.key}:segment-${segmentIndex}`}
																/>
																{#snippet meta()}
																	<!--
																	No ticks on an agent's own turn: a tick says whether something
																	YOU sent arrived, and this did not come from you. Time only.
																-->
																	<BubbleMeta
																		at={message.at ?? 0}
																		run={bubbleRun(row.run, segments, segmentIndex)}
																	/>
																{/snippet}
															</Bubble>
														{:else}
															<MessageBlocks
																blocks={segment.blocks}
																mono={prefs.value.monoSize}
																scope={`${detail.paneId}:${row.key}:segment-${segmentIndex}`}
																{showTools}
																showThinking={prefs.value.showThinking}
															/>
														{/if}
													{/each}
												{:else}
													<div
														class="border-l-2 pl-2.5 [overflow-wrap:anywhere] text-body {harnessBorder(
															detail.agent
														)}"
													>
														<MessageBlocks
															blocks={message.blocks ?? []}
															mono={prefs.value.monoSize}
															scope={`${detail.paneId}:${row.key}`}
															{showTools}
															showThinking={prefs.value.showThinking}
														/>
													</div>
												{/if}
											</div>
											{#if !prefs.value.bubbles}
												<BubbleMeta at={message.at ?? 0} run={row.run} row />
											{/if}
										</div>
									{/if}
								{/if}
							{/each}

							<!--
								What the harness says it is doing, in its own words. "working"
								was all bordr could say; the pane has always known the verb,
								the elapsed time and the tokens spent.
							-->
							{#if detail.status === 'working'}
								<div class="ml-[22px]">
									<div class="flex items-center gap-1.5 font-mono text-[11px] text-muted">
										{#each [0, 1, 2] as n (n)}
											<span
												class="h-1 w-1 rounded-full bg-status-working motion-safe:animate-[bordr-pulse_1.2s_ease-in-out_infinite]"
												style="animation-delay: {n * 0.2}s; opacity: {1 - n * 0.35}"
											></span>
										{/each}
										<span class="min-w-0 truncate"
											>{(prefs.value.showActivity ? detail.activity?.text : null) ??
												'working'}</span
										>
									</div>
									{#if prefs.value.showActivity && detail.activity?.tip}
										<p class="mt-0.5 text-[11px] text-faint">{detail.activity.tip}</p>
									{/if}
								</div>
							{/if}

							<!--
							Sent, accepted by herdr, not yet in the transcript.

							BELOW the working indicator, which is where the terminal puts
							it: the agent is still finishing the turn above, and your
							prompt is waiting behind it. Above the spinner it read as
							though it had already been picked up.
						-->
						{/if}

						{#if toolCount > 0 && prefs.value.workControl === 'inline'}
							<div class="flex justify-center">
								<button
									class="rounded-full px-3 py-1 text-[11.5px] text-working"
									onclick={() => {
										showTools = !showTools;
										prefs.set('showWork', showTools);
									}}
								>
									{showTools ? 'Hide' : 'Show'} tools ({toolCount})
								</button>
							</div>
						{/if}
					</div>

					{@render pickerCard()}

					{#if !detail.picker && detail.menu}
						<!-- A menu bordr could not read as options (omp's model browser,
					     Claude Code's /config): say so, and open the key strip. -->
						<section
							class="mt-4 flex overflow-hidden rounded-xl border border-blocked-edge bg-blocked-surface"
						>
							<span class="w-1 shrink-0 self-stretch bg-blocked"></span>
							<div class="min-w-0 flex-1 p-3">
								<p class="font-mono text-[10.5px] tracking-[.3px] text-blocked-ink">
									⌨ MENU OPEN ON THE TERMINAL
								</p>
								<p class="mt-1.5 text-[13px] [overflow-wrap:anywhere] text-muted">{detail.menu}</p>
								{#if !showControls}
									<button
										class="mt-2.5 rounded-lg bg-ink px-3.5 py-2 text-[13px] font-medium text-card"
										onclick={() => openControls(true)}
									>
										Show the screen and key strip
									</button>
								{/if}
							</div>
						</section>
					{/if}

					{#if showControls}
						<div class="mt-4">
							<!--
							The whole pane, scrollable, held at the bottom where the prompt
							and footer live; a long panel (Claude Code's /config) is read by
							scrolling up inside the box rather than being cut off.
						-->
							<div
								use:termGrid
								bind:this={screenBox}
								onscroll={onScreenScroll}
								class="term max-h-[60vh] overflow-auto rounded-[10px] border border-hairline bg-card px-3 py-2.5 text-body"
								style="font-size: {prefs.value.monoSize}px"
							>
								{#each detail.screenTail.split('\n') as line, i (i)}
									<!--
									Safe: ansiToHtml escapes every HTML metacharacter in the payload
									and emits only <span style="…"> wrappers for SGR colour — proven
									by the escaping cases in src/lib/ansi.test.ts. Terminal output is
									untrusted, which is exactly why it is escaped rather than trusted.
								-->
									<!-- eslint-disable svelte/no-at-html-tags -->
									<div class="whitespace-pre">{@html ansiToHtml(line, true) || '&nbsp;'}</div>
								{/each}
							</div>
							<p class="mt-1 text-[11.5px] text-faint">
								The pane's screen, live · scroll up inside it for the rest
							</p>
						</div>
					{/if}
				</main>
			</div>

			<div data-viewport-composer class="sticky bottom-0 z-10 w-full {widths}">
				<!--
						Above the whole composer stack, never on it: the suggestion chip
						and the input are the two things you are reaching for, and a pill
						parked over either is worse than no pill. Absolute inside the
						sticky wrapper, so it overlays the transcript only.
					-->
				{#if !following}
					<div class="pointer-events-none absolute -top-9 right-0 left-0 flex justify-center">
						<button
							class="pointer-events-auto flex items-center gap-1 rounded-full border border-hairline bg-card px-3 py-1.5 text-[12.5px] text-working shadow-[0_2px_8px_rgba(0,0,0,.18)]"
							onclick={() => {
								following = true;
								glideBottom();
							}}
						>
							<span aria-hidden="true">↓</span> Latest
						</button>
					</div>
				{/if}
				<div
					class="border-t border-hairline bg-page px-3 py-2.5"
					style="padding-bottom: max(0.625rem, env(safe-area-inset-bottom))"
				>
					<!--
					The harness's own ghost prompt. Tapping fills the box rather than
					sending: on a phone you cannot see what you are about to commit to
					the way you can in a terminal, and it is usually a starting point
					worth editing. Hidden the moment you type anything of your own.
				-->
					{#if prefs.value.showSuggestions && detail.suggestion && draft.trim() === ''}
						<button
							class="mb-2 flex w-full items-center gap-2 rounded-xl border border-hairline bg-card px-3 py-2 text-left"
							onclick={() => {
								draft = detail.suggestion ?? '';
								textarea?.focus();
							}}
						>
							<span class="shrink-0 text-[13px] text-faint" aria-hidden="true">&rarr;</span>
							<span class="min-w-0 flex-1 truncate text-[14px] text-muted">{detail.suggestion}</span
							>
						</button>
					{/if}

					{#if previews.length > 0 || preparing > 0}
						<div class="mb-2 flex items-center gap-2 overflow-x-auto">
							{#each previews as src, i (src)}
								{@const file = attachments[i]}
								<span class="relative shrink-0">
									{#if src.startsWith('blob:')}
										<img
											{src}
											alt=""
											class="h-16 w-16 rounded-[10px] border border-hairline object-cover"
										/>
									{:else}
										<!-- A file has nothing to preview; its name and size say which one it is. -->
										<span
											class="flex h-16 w-28 flex-col justify-center gap-0.5 rounded-[10px] border border-hairline bg-card px-2 text-[11px]"
										>
											<Icon name="paperclip" size={14} class="text-muted" />
											<span class="truncate text-ink">{file?.name || 'file'}</span>
											<span class="font-mono text-faint"
												>{file && file.size >= 1024 * 1024
													? `${(file.size / (1024 * 1024)).toFixed(1)} MB`
													: `${Math.max(1, Math.round((file?.size ?? 0) / 1024))} KB`}</span
											>
										</span>
									{/if}
									<button
										class="absolute -top-1.5 -right-1.5 flex h-[22px] w-[22px] items-center justify-center rounded-full bg-ink text-[11px] text-card"
										aria-label="Remove {file?.name || 'attachment'}"
										onclick={() => removeAt(i)}>✕</button
									>
								</span>
							{/each}
							{#if preparing > 0}
								<span
									class="flex h-16 w-16 shrink-0 items-center justify-center rounded-[10px] border border-dashed border-hairline font-mono text-[11px] text-faint"
									role="status"
									aria-live="polite"
								>
									{preparing > 1 ? `${preparing} more…` : 'shrinking…'}
								</span>
							{/if}
							<span class="shrink-0 font-mono text-[11px] text-faint">{attachments.length} / 6</span
							>
						</div>
					{/if}

					{#if slashQuery}
						<div
							bind:this={commandBox}
							class="mb-2 max-h-[45vh] overflow-y-auto rounded-xl border border-edge bg-card"
							role="listbox"
							aria-label="Slash commands"
						>
							{#if commandList === null}
								<p class="px-3 py-2 text-[12.5px] text-muted">Loading commands…</p>
							{:else if suggestions.length === 0}
								<p class="px-3 py-2 text-[12.5px] text-muted">Nothing matches {draft}.</p>
							{:else}
								{#each suggestions as command, i (command.name)}
									<button
										type="button"
										role="option"
										aria-selected={i === commandIndex}
										class="flex w-full items-baseline gap-2 border-b border-hairline px-3 py-2 text-left last:border-b-0 {i ===
										commandIndex
											? 'bg-working-bg'
											: ''}"
										onpointerenter={() => (commandIndex = i)}
										onclick={() => pickCommand(command)}
									>
										<span class="shrink-0 font-mono text-[13px] text-working">/{command.name}</span>
										<span class="min-w-0 flex-1 truncate text-[12.5px] text-muted"
											>{command.description}</span
										>
										{#if command.source !== 'builtin'}
											<span class="shrink-0 font-mono text-[10px] text-faint">{command.source}</span
											>
										{/if}
									</button>
								{/each}
							{/if}
						</div>
					{/if}

					{@render errorBanner()}

					{#if typedInto && detail.picker}
						<!--
							Typed, not sent — and the difference matters, because Enter
							inside a picker takes the highlighted option rather than what
							was just typed. The key strip is where ⏎ lives.
						-->
						<p role="status" class="mb-2 rounded-[10px] bg-chip px-3 py-2 text-[12.5px] text-muted">
							Typed into the question. Press <span class="font-mono">⏎</span> on the key strip when it
							looks right — the question's own footer says what else it takes.
						</p>
					{/if}

					<!--
					A `!` draft is a SHELL command, not a message to the agent — it runs
					on the host. The box says so before you send it, because the two are
					one keystroke apart and only one of them is undoable.
				-->
					<div class="zm-composer tap-wrap">
						<div
							class="tap-composer flex items-end gap-1.5 rounded-xl border p-2 {isShell
								? 'border-working bg-working-bg'
								: 'border-edge bg-card'}"
						>
							<button
								class="tap-44 flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-lg {showControls
									? 'bg-working-bg text-working'
									: 'text-muted'}"
								aria-label="Manual controls"
								aria-pressed={showControls}
								onclick={toggleControls}
							>
								<Icon name="keyboard" size={19} />
							</button>
							<button
								class="tap-44 flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-lg {composerMasked
									? 'bg-blocked-bg text-blocked-ink'
									: 'text-muted'}"
								aria-label={!composerMasked
									? 'Hide input'
									: composerLocked
										? 'Show input'
										: 'Password prompt: input hidden'}
								title={!composerMasked
									? 'Hide what you type, for a password'
									: composerLocked
										? 'Input hidden: tap to show it again'
										: 'Asking for a password: input is hidden and not saved'}
								aria-pressed={composerMasked}
								onclick={() => (composerLocked = !composerLocked)}
							>
								<Icon name="lock" size={19} />
							</button>
							<!-- No files or dictation for a password. -->
							{#if !composerMasked}
								<button
									class="tap-44 flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-lg text-muted"
									aria-label="Attach files"
									onclick={() => fileInput?.click()}
								>
									<Icon name="paperclip" size={19} />
								</button>
							{/if}
							<!--
							No `accept`. With `image/*` Android offers the camera and the
							gallery only; with nothing it offers its whole chooser — camera,
							photos and files, the one Teams and WhatsApp open.
						-->
							<input
								bind:this={fileInput}
								type="file"
								multiple
								class="hidden"
								onchange={(e) => void addFiles(e.currentTarget)}
							/>
							<!--
							pr-2, not scrollbar-gutter: once the draft is long enough to
							scroll, a phone draws its scrollbar as an OVERLAY, on top of
							the text rather than beside it, and clipped the last character
							of every wrapped line. A reserved gutter does nothing about an
							overlay; padding is what moves the text out from under it.
						-->
							<!--
							A shell line is case sensitive, and a phone turns `! git` into
							`! Git` (command not found), so the keyboard stays out of it.
						-->
							<!--
							`aria-label` as well as the placeholder. The placeholder says what
							this box does RIGHT NOW — run a command on the host, answer the
							question on screen — which is useful and is exactly why it cannot
							be the name: it moves with the pane's state, and a placeholder
							disappears the moment you type into it.
						-->
							{#if composerMasked}
								<input
									type="password"
									bind:value={secretValue}
									onfocus={holdComposerRefresh}
									oninput={holdComposerRefresh}
									onblur={onComposerBlur}
									onkeydown={(e) => {
										if (e.key === 'Enter' && !e.isComposing) {
											e.preventDefault();
											void send();
										}
									}}
									autocomplete="off"
									aria-label="Password for this pane"
									placeholder="password, not saved"
									class="min-w-0 flex-1 bg-transparent py-1.5 pr-2 text-[16px] placeholder:text-faint focus:outline-none"
								/>
							{:else}
								<textarea
									data-draft-saved
									bind:this={textarea}
									bind:value={draft}
									onfocus={holdComposerRefresh}
									oninput={holdComposerRefresh}
									onblur={onComposerBlur}
									onkeydown={onKeydown}
									onpaste={onPaste}
									rows="1"
									aria-label="Message"
									autocapitalize={shellKeyboard ? 'off' : undefined}
									autocomplete={shellKeyboard ? 'off' : undefined}
									spellcheck={shellKeyboard ? false : undefined}
									{...shellKeyboard ? { autocorrect: 'off' } : {}}
									placeholder={isShell
										? 'Runs on the host…'
										: detail.picker
											? writeIn
												? 'Type your answer, then send…'
												: 'Type into the question…'
											: 'Type a reply…'}
									class="[field-sizing:content] max-h-[min(10rem,22dvh)] min-w-0 flex-1 resize-none bg-transparent py-1.5 pr-2 text-[16px] placeholder:text-faint focus:outline-none"
								></textarea>
							{/if}
							{#if speechSupported && !composerMasked}
								{#if dictating}
									<button
										class="flex h-[34px] shrink-0 items-center gap-1.5 rounded-full bg-danger-bg px-2.5"
										aria-label="Stop dictation"
										onclick={toggleDictation}
									>
										<span class="h-2.5 w-2.5 rounded-[2px] bg-danger" aria-hidden="true"></span>
										<span class="flex items-end gap-px" aria-hidden="true">
											{#each [3, 6, 4, 8, 5, 9, 4, 7, 3, 6] as h, n (n)}
												<span
													class="w-px bg-danger motion-safe:animate-[bordr-pulse_1s_ease-in-out_infinite]"
													style="height: {h}px; animation-delay: {n * 0.08}s"
												></span>
											{/each}
										</span>
										<span class="font-mono text-[11px] text-danger-ink">stop</span>
									</button>
								{:else}
									<button
										class="tap-44 flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-lg text-muted"
										aria-label="Dictate"
										onclick={toggleDictation}
									>
										<Icon name="mic" size={19} />
									</button>
								{/if}
							{/if}
							<button
								class="tap-44 tap-send flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-lg text-white {(composerMasked
									? secretValue
									: draft.trim()) || attachments.length > 0
									? 'bg-working'
									: 'bg-idle-rail'}"
								aria-label="Send"
								disabled={busy || preparing > 0}
								onclick={send}
							>
								{#if busy || preparing > 0}
									<Spinner size={17} label="Sending" />
								{:else}
									<Icon name="arrow-up" size={19} />
								{/if}
							</button>
						</div>
					</div>

					{#if dictating}
						<p class="mt-1.5 text-center text-[11px] text-faint" role="status">
							{#if interim}
								<span class="italic">{interim}</span>
							{:else}
								Web Speech · {prefs.value.dictationLang} ·
								{prefs.value.dictationHold ? 'until you tap stop' : 'stops at a pause'}
								{screenHeld ? '· screen stays on' : ''} ·
								{prefs.value.enterSends ? '⏎ sends' : '⌘⏎ sends, ⏎ is a newline'}
							{/if}
						</p>
					{/if}

					{#if showControls}
						<div class="mt-2 grid grid-cols-9 gap-[5px]">
							{#each KEY_STRIP as key (key.k)}
								<button
									class="min-h-11 rounded-md py-2.5 font-mono text-[12px] {flashKey === key.k
										? 'bg-working text-white'
										: 'bg-key text-key-ink'}"
									aria-label={key.k}
									onclick={() => tapKey(key.k)}
								>
									{key.l}
								</button>
							{/each}
						</div>
					{/if}
				</div>
				<!--
						The other home for the status block: under the composer, where the
						on-screen keyboard covers it rather than the conversation.
					-->
				<!--
					Parked under the composer, this block is the last thing on the
					screen, so the home bar and the navigation bar are ITS problem:
					the composer's own safe-area padding now sits above it and
					protects nothing. Without this the rows are drawn into the
					gesture area.
				-->
				{#if detail.statusLines.length > 0 && prefs.value.statusPosition === 'bottom'}
					<div
						class="border-t border-hairline bg-page pt-1.5"
						style="padding-bottom: max(0.5rem, env(safe-area-inset-bottom))"
					>
						<StatusBlock
							rows={statusRows}
							agent={detail.agent}
							open={statusOpen}
							ontoggle={() => (statusOpen = !statusOpen)}
						/>
					</div>
				{/if}
			</div>
		{/if}
	</div>
{/snippet}
{#snippet pickerCard()}
	{#if detail.picker && detail.picker.options.length > 0 && !askHidden}
		<section
			class="mt-4 flex overflow-hidden rounded-xl border border-blocked-edge bg-blocked-surface shadow-[0_6px_18px_rgba(217,119,6,.10)]"
		>
			<span class="w-1 shrink-0 self-stretch bg-blocked"></span>
			<div class="min-w-0 flex-1 p-3">
				<p class="font-mono text-[10.5px] tracking-[.3px] text-blocked-ink">
					? WAITING ON YOU{detail.picker.multi ? ' · MULTI-SELECT' : ''}
				</p>
				<!--
					What is being approved, above the question that asks about it.
					"Do you want to proceed?" with two buttons and no subject is an
					approval prompt with the one thing you need to decide on
					missing — it was on screen the whole time, one line further up.
				-->
				{#if detail.picker.context.length > 0}
					<div
						class="mt-1.5 max-h-40 overflow-y-auto rounded-lg bg-code-bg px-2.5 py-2 font-mono text-[11.5px] break-words whitespace-pre-wrap text-code-ink"
					>
						{detail.picker.context.join('\n')}
					</div>
				{/if}
				{#if detail.picker.question}
					<p class="mt-1.5 text-[15px]">{detail.picker.question}</p>
				{/if}
				<div class="zm-answers mt-2 flex flex-col gap-1.5">
					{#each detail.picker.options as option (option.index)}
						{@const sending = sendingIndex === option.index}
						{@const ticked = shownChecked(
							pendingTicks,
							tickKey(detail.paneId, pickerKey, option.index),
							option.checked === true
						)}
						<button
							class="flex items-center gap-2 rounded-lg px-3 py-2.5 text-left text-[14px] transition-opacity {busy &&
							!sending &&
							!detail.picker.multi
								? 'opacity-40'
								: ''} {hydrated ? '' : 'opacity-40'} {sending ? 'animate-pulse' : ''} {detail.picker
								.multi
								? ticked
									? 'border border-working bg-card'
									: 'border border-black/[.08] bg-card dark:border-white/[.08]'
								: option.selected || sending
									? 'bg-ink text-card'
									: 'border border-black/[.08] bg-card dark:border-white/[.08]'}"
							disabled={!hydrated || (busy && !detail.picker.multi)}
							aria-pressed={option.writeIn ? writeIn?.index === option.index : undefined}
							onclick={() => (option.writeIn ? startWriteIn(option) : answer(option.index))}
						>
							{#if detail.picker.multi && option.checked !== undefined}
								<span
									class="flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] text-[12px] {ticked
										? 'bg-working text-white'
										: 'border-[1.5px] border-idle-rail'}">{ticked ? '✓' : ''}</span
								>
							{:else if sending}
								<!-- In place of the number, not beside it: the row must not
								     reflow under the finger that just left it. -->
								<Spinner size={14} label="Sending your answer" />
							{:else}
								<span class="shrink-0 font-mono text-[12px]"
									>{option.selected ? '❯ ' : ''}{option.index}</span
								>
							{/if}
							<span class="min-w-0 flex-1"
								>{option.label}{#if option.writeIn}<span class="text-muted" aria-hidden="true">
										✎</span
									>{/if}{#if option.writeIn && writeIn?.index === option.index}<span
										class="block text-[12px] text-muted">Type your answer below, then send.</span
									>{/if}</span
							>
						</button>
					{/each}
				</div>
				{#if detail.picker.multi}
					<button
						class="zm-answers mt-2.5 flex w-full items-center justify-center gap-2 rounded-lg bg-ink py-3 text-[14px] font-medium text-card disabled:opacity-50"
						disabled={!hydrated || busy}
						onclick={() => answer(-1, undefined, true)}
					>
						{#if busy}<Spinner size={14} label="Sending your selection" />{/if}
						Submit selection
					</button>
				{/if}
				<p class="mt-2 text-[11px] text-faint">
					{#if wideScreen}
						Desktop keyboard: {detail.picker.axis === 'horizontal' ? '←/→' : '↑/↓'} moves; 1–9 chooses;
						Enter confirms the highlighted option.
					{:else if detail.picker.axis === 'horizontal'}
						Arrow keys move the slider and Enter confirms; verified against the screen.
					{:else if detail.picker.numbered}
						Digit is sent as a keystroke and verified against the screen.
					{:else}
						Arrow keys and Enter are sent, then verified against the screen.
					{/if}
				</p>
			</div>
		</section>
	{/if}
{/snippet}
{#snippet splitTile(paneId: string)}
	{#if paneId === detail.paneId}
		<div
			class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden ring-1 ring-working/50 ring-inset"
			role="group"
			aria-label="Current pane"
			oncontextmenu={(event) => openPaneMenu(event, paneId, true)}
		>
			{@render conversation()}
		</div>
	{:else}
		<PaneScreen
			{paneId}
			mono={prefs.value.monoSize}
			onopen={() => void openSplitPane(paneId)}
			oncontext={(event) => openPaneMenu(event, paneId)}
		/>
	{/if}
{/snippet}

{#snippet paneHeader()}
	<AppHeader
		onmenu={() =>
			wideScreen ? prefs.set('sidebarOpen', !prefs.value.sidebarOpen) : (treeOpen = !treeOpen)}
		menuLabel={wideScreen
			? prefs.value.sidebarOpen
				? 'Hide the session list'
				: 'Show the session list'
			: 'Session list'}
		menuExpanded={wideScreen ? prefs.value.sidebarOpen : treeOpen}
		middle={headerTitle}
		actions={headerActions}
		below={detail.cwd || detail.branch || modelLine.model ? headerLocation : undefined}
	/>
{/snippet}

<!--
	Desktop adds a session tree beside the conversation; the phone gets
	exactly what it had. Everything is one breakpoint — there is no second
	conversation component to keep in step, which is what makes this safe.
-->
<!--
	Every link out of an agent replaces rather than pushes, unless you have
	asked for the old behaviour. Swiping already did this; tapping a pane in
	the drawer, a tab in the strip, or a tile in the split did not, so a few
	minutes of switching left the back gesture ten steps from the agents list.
	Back is the way home on a phone. Sideways is what the strip and the swipe
	are for.
-->
<div
	class="lg:flex lg:h-dvh lg:flex-col lg:overflow-hidden"
	data-sveltekit-replacestate={prefs.value.backTo === 'home' ? '' : 'false'}
	use:tabViewport={{
		enabled: !!viewportTab && (!wideScreen || !!splitLayout),
		mobile: !wideScreen,
		tabId: viewportTab?.tabId ?? detail.tabId,
		paneId: detail.paneId,
		tree: viewportTab?.tree,
		mono: prefs.value.monoSize,
		density: prefs.value.terminalDensity,
		onactive: (active) => (viewportOwned = active)
	}}
>
	{#if wideScreen}
		<header class="shrink-0 border-b border-hairline bg-page">
			{@render paneHeader()}
		</header>
	{/if}
	<div class="lg:flex lg:min-h-0 lg:w-full lg:min-w-0 lg:flex-1">
		<!--
		Mounted only at desktop widths, not merely hidden: a `hidden lg:block`
		aside still exists on a phone, which meant two trees polling /api/panes
		and a stray copy of the drawer's markup in the DOM.
	-->
		{#if wideScreen && prefs.value.sidebarOpen}
			<aside class="relative hidden shrink-0 lg:block" style="width: {prefs.value.sidebarWidth}px">
				<SessionTree
					current={detail.paneId}
					onnew={() => (showNewAgent = true)}
					onselect={(paneId) => void openSplitPane(paneId)}
				/>
				<SidebarResizer onreset={() => prefs.set('sidebarWidth', DEFAULT_SIDEBAR)} />
			</aside>
		{/if}

		<!--
		The same tree as a drawer below lg. One component, so the phone and the
		desktop can never drift; only how it is presented changes.
	-->
		{#if treeOpen}
			<div class="fixed inset-0 z-40 lg:hidden">
				<!--
					The scrim closes the drawer on a tap, but it is not the control:
					the drawer's own header has a labelled Close button now, so
					announcing this as a second "Close the session list" would put two
					identically named buttons in the tree for one job. Presentational,
					and not focusable, so the real button is the one you reach.
				-->
				<button
					class="no-press absolute inset-0 bg-black/40"
					aria-hidden="true"
					tabindex="-1"
					onclick={() => (treeOpen = false)}
				></button>
				<div class="absolute inset-y-0 left-0 w-[86%] max-w-[320px] shadow-2xl">
					<SessionTree
						current={detail.paneId}
						onclose={() => (treeOpen = false)}
						home
						onnew={() => {
							treeOpen = false;
							showNewAgent = true;
						}}
					/>
				</div>
			</div>
		{/if}
		{#if wideScreen && splitLayout}
			<!--
			The focused agent keeps its normal conversation view. Every sibling is
			a live visible-grid terminal with click-to-focus navigation and no input
			controls of its own. Mobile keeps the same single-pane view.
		-->
			<!--
				min-w-0 matters here: without it this flex item sizes to its
				content, and a pane whose screen holds one long unwrapped line
				pushed the whole split wider than the window rather than scrolling
				inside its own tile.
			-->
			<div data-viewport-surface class="flex min-h-0 min-w-0 flex-1 overflow-hidden">
				<PaneSplit
					node={splitLayout.tree}
					active={detail.paneId}
					tile={splitTile}
					canonical={viewportOwned}
					tabId={splitLayout.tabId}
				/>
			</div>
		{:else}
			{@render conversation()}
		{/if}
	</div>
	<NewAgentSheet open={showNewAgent} onclose={() => (showNewAgent = false)} />
	{#if resourceMenu}
		<ResourceContextMenu
			target={resourceMenu.target}
			x={resourceMenu.x}
			y={resourceMenu.y}
			onchoose={chooseResourceAction}
			onclose={() => (resourceMenu = null)}
			core={onCore}
		/>
	{/if}
	{#if controlling}
		<ControlSheet
			onstart={() =>
				(closingContext = { current: detail.paneId, siblings: [...tabSiblings], all: [...order] })}
			targets={shownControlTargets}
			initialAction={controlIntent}
			subagents={contextControlTarget ? [] : subs}
			toggles={contextControlTarget ? [] : conversationToggles}
			onsubagent={(id) => {
				controlling = false;
				openSub = id;
			}}
			onclose={closeControls}
			ondone={afterControl}
			core={onCore}
			onworktrees={!onCore && !contextControlTarget && detail.cwd
				? () => {
						controlling = false;
						worktrees = true;
					}
				: undefined}
		/>
	{/if}
	{#if worktrees && detail.cwd}
		<WorktreeSheet
			pane={detail.paneId}
			cwd={detail.cwd}
			onclose={() => (worktrees = false)}
			ondone={() => void invalidateAll()}
		/>
	{/if}
	{#if openSubAgent}
		<SubagentSheet pane={detail.paneId} agent={openSubAgent} onclose={() => (openSub = null)} />
	{/if}
</div>

<style>
	/*
	 * Desktop width changes used to reflow every off-screen tool result and code
	 * block in the loaded transcript. Let Chromium skip those rows while keeping
	 * their last measured height, so resizing works on what is actually visible.
	 */
	@media (min-width: 1024px) {
		:global(.transcript-rows > *) {
			content-visibility: auto;
			contain-intrinsic-block-size: auto 5rem;
			padding-inline: 16px;
			margin-inline: -16px;
		}
	}

	/*
	 * The tail on the last bubble of a run.
	 *
	 * A rotated square with two of its four sides drawn, so it reads as the
	 * bubble's own outline carrying on past the corner rather than as a
	 * separate shape stuck to the side. Its fill is the bubble's fill and its
	 * strokes are --tail-ink, both handed down from the inline style, so it
	 * follows the harness colour and the outline/fill setting without this
	 * rule needing to know about either.
	 */
	:global(.tail) {
		position: relative;
	}

	/*
	 * In flight. A slow breath rather than a spinner: the message is already
	 * readable and the only thing unresolved is whether it has landed, so the
	 * bubble should look provisional, not busy.
	 */
	:global(.sending) {
		animation: bordr-sending 1.1s ease-in-out infinite;
	}

	@keyframes bordr-sending {
		0%,
		100% {
			opacity: 0.45;
		}
		50% {
			opacity: 0.8;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		:global(.sending) {
			animation: none;
			opacity: 0.6;
		}
	}

	/*
	 * Terminal snapshots, not UI text. The system monospace goes first: IBM
	 * Plex Mono has no box-drawing glyphs, so a mixed line falls back per glyph
	 * and loses its grid. `.tc` then pins whatever font does serve a non-ASCII
	 * glyph to exactly one cell, which is what keeps a ruler and its marker in
	 * the same column.
	 */
	.term {
		font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, 'DejaVu Sans Mono', monospace;
		font-variant-ligatures: none;
	}
	.term :global(.tc) {
		display: inline-block;
		/* --cell is measured from this element's real font; 1ch is only a last
		   resort for the moment before the action runs. */
		width: var(--cell, 1ch);
		text-align: center;
		overflow: hidden;
	}
	.term :global(.tc-w) {
		width: calc(var(--cell, 1ch) * 2);
	}
</style>
