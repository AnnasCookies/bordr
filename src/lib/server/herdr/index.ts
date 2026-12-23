import { env } from '#lib/server/env.js';
import { error } from '@sveltejs/kit';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isDefaultSpaceName, tabName } from '#lib/tab-label.js';
import type { AgentStatus, AgentSummary } from '#lib/types.js';
import { existsSync } from 'node:fs';
import { HerdrClient, HerdrRequestError } from './client';
import { CORE_GENERATION, judgeCompatibility, type Compatibility } from './compat';
import { CoreClient } from './core';
import { SubscriptionManager } from './subscriptions';
import { activeConnections, connectionKey, ensureConnection } from './connections';
import { setCoreMachines, type Machine } from './machines';
import { formatPane, parsePane } from './address';
import { promptWithPaneFallback } from './prompt-retry';
import { looksLikePasswordPrompt, ttyAsksSecret } from './secret-prompt';
import { parsePicker } from '../picker';
import { readScopeFor, readState, seenStatus } from '../state-store';

const DEFAULT_SOCKET = join(homedir(), '.config', 'herdr', 'sessions', 'main', 'herdr.sock');

/** herdr-core's client socket (its docs/security.md): `<runtime>/herdr-core/<session>.sock`. */
function coreSocket(): string {
	if (env.HC_SOCKET) return env.HC_SOCKET;
	const runtime = env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 0}`;
	return join(runtime, 'herdr-core', 'default.sock');
}

/**
 * Which herdr a socket belongs to, by where it lives: core's sit in a
 * `herdr-core` directory, the TUI's are `herdr.sock`. Set HERDR_BACKEND to
 * say so outright when a socket has been moved somewhere that hides it.
 */
export function isCoreSocket(path: string): boolean {
	if (env.HERDR_BACKEND === 'core') return true;
	if (env.HERDR_BACKEND === 'tui') return false;
	return path.split('/').includes('herdr-core');
}

/**
 * `…/sessions/<name>/herdr.sock` names its session by directory. The default
 * session's socket sits in herdr's config dir itself (`~/.config/herdr/herdr.sock`),
 * which names nothing — reading the directory there reported "herdr".
 */
export function sessionName(socketPath: string): string {
	const parts = socketPath.split('/').filter(Boolean);
	if (isCoreSocket(socketPath)) return (parts.at(-1) ?? 'default').replace(/\.sock$/, '');
	return parts.at(-3) === 'sessions' ? parts[parts.length - 2] : 'default';
}
const STATUSES: AgentStatus[] = ['idle', 'working', 'blocked', 'done', 'unknown'];
const RANK: Record<AgentStatus, number> = { blocked: 0, working: 1, done: 2, idle: 3, unknown: 4 };

let client: HerdrClient | undefined;
let manager: SubscriptionManager | undefined;
let managerPending: Promise<SubscriptionManager> | undefined;

/**
 * Which socket to drive. HERDR_SOCKET wins, then HERDR_BACKEND. With neither,
 * a TUI socket that exists is kept over core's: on Linux `hc server status`
 * starts an empty core, which then outranking a working TUI session would
 * empty bordr without a word. Core is used when it is all there is.
 * `note` says why when both exist, for the server log.
 */
export function chooseSocket(options: {
	herdrSocket?: string;
	backend?: string;
	core: string;
	tui: string;
	exists: (path: string) => boolean;
}): { path: string; note?: string } {
	const { herdrSocket, backend, core, tui, exists } = options;
	if (herdrSocket) return { path: herdrSocket };
	if (backend === 'core') return { path: core };
	if (backend === 'tui') return { path: tui };
	if (exists(tui)) {
		return exists(core)
			? {
					path: tui,
					note: `herdr-core is running too (${core}); set HERDR_BACKEND=core to use it`
				}
			: { path: tui };
	}
	return { path: exists(core) ? core : tui };
}

function socketPath(): string {
	const { path, note } = chooseSocket({
		herdrSocket: env.HERDR_SOCKET,
		backend: env.HERDR_BACKEND,
		core: coreSocket(),
		tui: DEFAULT_SOCKET,
		exists: existsSync
	});
	if (note) console.log(`bordr: ${note}`);
	return path;
}

/**
 * The client is stateless per request (connect-per-request), so the
 * singleton never needs reconnection handling.
 *
 * The resolved path is logged once here, where it is first used: a wrong
 * HERDR_SOCKET otherwise surfaces only as "herdr is not reachable" on the
 * phone, with nothing in the server log to say which path was tried.
 */
export function getClient(): HerdrClient {
	if (!client) {
		const path = socketPath();
		const core = isCoreSocket(path);
		console.log(`bordr: ${core ? 'herdr-core' : 'herdr'} socket ${path}`);
		client = core ? new CoreClient(path) : new HerdrClient(path);
		if (core) {
			setCoreMachines([], loadCoreMachines);
			void loadCoreMachines();
		}
	}
	return client;
}

let coreMachinesAt = 0;
let coreMachinesPending: Promise<void> | undefined;

/**
 * herdr-core's machines as bordr machines. Throttled: the tree asks on every
 * poll, and the list changes only when someone runs `hc machine add`.
 */
async function loadCoreMachines(): Promise<void> {
	if (coreMachinesPending) return coreMachinesPending;
	const herdr = getClient();
	if (!(herdr instanceof CoreClient) || Date.now() - coreMachinesAt < 10_000) return;
	coreMachinesAt = Date.now();
	coreMachinesPending = herdr
		.machines()
		.then((machines) => {
			setCoreMachines(
				machines
					// Core's machine names are `a-z 0-9 - _ .`; anything else is not ours to address.
					.filter((m) => /^[a-z0-9._-]{1,32}$/.test(m.name))
					.map((m) => ({
						id: m.name,
						label: m.name,
						target: m.target ?? m.name,
						session: 'core',
						enabled: true,
						core: { socket: herdr.socketPath, state: m.state ?? 'unknown' }
					}))
			);
		})
		.catch(() => {
			coreMachinesAt = 0; // core down: try again on the next ask
		})
		.finally(() => {
			coreMachinesPending = undefined;
		});
	return coreMachinesPending;
}

/**
 * The client for a pane address: this host, or the machine it names.
 *
 * Throws for a machine that is configured but not reachable, so the caller
 * reports "not reachable" rather than silently answering with local panes.
 */
export async function clientFor(machineId: string, expectedScope?: string): Promise<HerdrClient> {
	let herdr: HerdrClient;
	if (!machineId) herdr = getClient();
	else {
		const connection = await ensureConnection(machineId);
		if (!connection || connection.error) {
			throw new HerdrRequestError(
				'machine_unreachable',
				connection?.error ?? `machine ${machineId} is not reachable`
			);
		}
		herdr = connection.client;
	}
	// The returned client keeps its original forward; an editable id must not
	// redirect an in-flight answer to a different target or session.
	if (expectedScope !== undefined && (machineId ? herdr.sourceScope : '') !== expectedScope)
		throw error(409, 'the pane target changed before input could be sent');
	return herdr;
}

/**
 * Memoised on the PROMISE, not just the result: the push watcher and the
 * first SSE request both call this at boot, and without this guard a race
 * builds two managers — two event streams, two listener sets, and every
 * notification sent twice.
 */
export async function getManager(): Promise<SubscriptionManager> {
	if (manager) return manager;
	if (managerPending) return managerPending;

	managerPending = (async () => {
		const created = new SubscriptionManager(getClient(), 15_000, async () =>
			(await listAgents()).map((a) => a.paneId)
		);
		// Subscribe BEFORE the snapshot, then add the pane-scoped
		// subscriptions the snapshot names.
		//
		// herdr 0.9.0 (protocol 22): "New lifecycle event subscriptions now
		// start with live events rather than replaying retained history. API
		// clients should subscribe before taking their initial snapshot to
		// avoid missing changes." (#1270). Listing first left a window in
		// which a status change was neither in the snapshot nor on the stream.
		// The push watcher's reconcile poll would have found it eventually;
		// this stops it going missing in the first place.
		try {
			await created.start([]);
			await created.sync((await listAgents()).map((a) => a.paneId));
			manager = created;
			return created;
		} catch (error) {
			// A failed snapshot/scoped handshake must not orphan the globals
			// stream and heartbeat before getManager's next retry creates another.
			created.stop();
			throw error;
		}
	})();

	try {
		return await managerPending;
	} catch (e) {
		managerPending = undefined; // a failed boot must be retryable
		throw e;
	} finally {
		if (manager) managerPending = undefined;
	}
}

/**
 * Title precedence: a name the user gave the agent in herdr, then a named
 * workspace (default labels are bare numbers), then whatever terminal title
 * the harness wrote for itself.
 */
export function toSummary(
	raw: Record<string, unknown>,
	workspaceLabels: Map<string, string> = new Map(),
	tabLabels: Map<string, string> = new Map(),
	read: Record<string, number> = readState()
): AgentSummary {
	const status = raw.agent_status as AgentStatus;
	const paneId = String(raw.pane_id ?? '');
	const bareWorkspace = String(raw.workspace_id ?? '');
	const bareTab = String(raw.tab_id ?? '');
	// `rawAgent`/`rawPane` re-address `pane_id` but hand `tab_id` and
	// `workspace_id` through as herdr's bare ids. Left bare, a remote pane's tab
	// id carried no machine, so the tab controls parsed it as LOCAL and closed
	// this host's `w8:t1` when asked to close `tm-dev~w8:t1`. The machine the
	// pane is on is the machine its tab and workspace are on, and the address
	// format is the one the pane tree already uses.
	const { machineId } = parsePane(paneId);
	const readdress = (bare: string) => (bare ? formatPane(machineId, bare) : '');
	// Label maps come from the pane's own Herdr instance, keyed by its bare ids.
	// herdr names a space after its folder, so one started in a home folder or
	// a drive root is called `~`, `D:` or `/`. Like a default number, that
	// says nothing, and it outranked the tab name the work was given.
	const herdrLabel = workspaceLabels.get(bareWorkspace) ?? '';
	const workspaceLabel = isDefaultSpaceName(herdrLabel) ? '' : herdrLabel;
	// bordr has to name an agent to start it, and with nothing typed that name
	// is the harness (`claude`, or `claude-w38-p1` when taken). That says
	// nothing, and ranking it first hid the workspace's real name.
	const kind = typeof raw.agent === 'string' ? raw.agent : '';
	const given =
		typeof raw.name === 'string' &&
		raw.name &&
		!(
			kind &&
			(raw.name === kind ||
				(raw.name.startsWith(kind) && /^-w[0-9a-z]+-p\d+$/.test(raw.name.slice(kind.length))))
		)
			? raw.name
			: '';
	const named = given || workspaceLabel;
	// A default tab is labelled with its own number, which says nothing the
	// pane address does not already say.
	const tabLabel = tabName(tabLabels.get(bareTab) ?? '');
	const seq = Number(raw.state_change_seq ?? 0);
	const scope = machineId
		? typeof raw.bordr_read_scope === 'string'
			? raw.bordr_read_scope
			: undefined
		: '';
	return {
		paneId,
		agent: String(raw.agent ?? 'unknown'),
		title: named || String(raw.terminal_title_stripped ?? ''),
		status: seenStatus(
			STATUSES.includes(status) ? status : 'unknown',
			seq,
			!machineId || (scope !== undefined && scope === readScopeFor(paneId))
				? read[paneId]
				: undefined
		),
		cwd: String(raw.cwd ?? ''),
		seq,
		...(raw.parent_pane_id && raw.parent_pane_id !== raw.pane_id
			? { parentPaneId: formatPane(machineId, String(raw.parent_pane_id)) }
			: {}),
		...(machineId && scope ? { readScope: scope } : {}),
		workspaceId: readdress(bareWorkspace),
		workspaceLabel,
		tabId: readdress(bareTab),
		tabLabel: /^\d+$/.test(tabLabel) ? '' : tabLabel
	};
}

export async function workspaceLabels(herdr = getClient()): Promise<Map<string, string>> {
	try {
		const result = await herdr.request<{ workspaces?: Array<Record<string, unknown>> }>(
			'workspace.list'
		);
		return new Map(
			(result.workspaces ?? []).map((w) => [String(w.workspace_id ?? ''), String(w.label ?? '')])
		);
	} catch {
		return new Map(); // titles degrade to terminal titles, never an error
	}
}

/**
 * Tab id → the name on the tab.
 *
 * `agent.list` gives every pane its `tab_id` and nothing else about the tab,
 * so the name it is filed under — which is the name YOU gave it in herdr, and
 * usually the most recognisable thing about a pane — needs the second call.
 */
export async function tabLabels(herdr = getClient()): Promise<Map<string, string>> {
	try {
		const result = await herdr.request<{ tabs?: Array<Record<string, unknown>> }>('tab.list');
		return new Map((result.tabs ?? []).map((t) => [String(t.tab_id ?? ''), String(t.label ?? '')]));
	} catch {
		return new Map(); // a row without its tab name is still a usable row
	}
}

export function sortAgents(agents: AgentSummary[]): AgentSummary[] {
	return [...agents].sort((a, b) => RANK[a.status] - RANK[b.status]);
}

export async function listAgents(read = readState()): Promise<AgentSummary[]> {
	const herdr = getClient();
	// In parallel: three round trips cost what one does, and the list is on a
	// two-second beat, so doing them in turn would show.
	const [result, labels, tabs] = await Promise.all([
		herdr.request<{ agents: Record<string, unknown>[] }>('agent.list'),
		workspaceLabels(),
		tabLabels()
	]);
	return sortAgents(result.agents.map((a) => toSummary(a, labels, tabs, read)));
}

/**
 * One machine's agents, addressed as that machine's panes and stamped with
 * the scope they came from, the same way `rawAgent` does for one pane.
 */
export async function remoteAgentSnapshot(
	client: HerdrClient,
	machine: Machine
): Promise<RemoteSnapshot> {
	const [result, labels, tabs] = await Promise.all([
		client.request<{ agents: Record<string, unknown>[] }>('agent.list'),
		workspaceLabels(client),
		tabLabels(client)
	]);
	return {
		at: Date.now(),
		label: machine.label,
		labels,
		tabs,
		agents: result.agents.map((a) => ({
			...a,
			pane_id: formatPane(machine.id, String(a.pane_id ?? '')),
			bordr_read_scope: client.sourceScope
		}))
	};
}

interface RemoteSnapshot {
	at: number;
	label: string;
	agents: Record<string, unknown>[];
	labels: Map<string, string>;
	tabs: Map<string, string>;
}

/**
 * Other machines' agents, last known good, refreshed in the background.
 *
 * Same rule as the tree: the list never waits on ssh, because a machine that
 * is down costs a connect timeout, and the list is on a three-second beat.
 */
const remoteAgents = new Map<string, RemoteSnapshot>();
const remoteRefreshing = new Set<string>();
const REMOTE_REFRESH_MS = 3000;

function refreshRemoteAgents(): void {
	void (async () => {
		let connections: Awaited<ReturnType<typeof activeConnections>>;
		try {
			connections = await activeConnections();
		} catch {
			return;
		}
		const live = new Set(connections.map((c) => connectionKey(c.machine)));
		// A machine that has gone (or been switched off) stops being listed.
		for (const key of [...remoteAgents.keys()]) if (!live.has(key)) remoteAgents.delete(key);
		await Promise.all(
			connections.map(async (c) => {
				const key = connectionKey(c.machine);
				const entry = remoteAgents.get(key);
				if ((entry && Date.now() - entry.at < REMOTE_REFRESH_MS) || remoteRefreshing.has(key))
					return;
				remoteRefreshing.add(key);
				try {
					remoteAgents.set(key, await remoteAgentSnapshot(c.client, c.machine));
				} catch (e) {
					// Its last good list stands until the machine is gone.
					console.error(`bordr: machine ${c.machine.label} agents failed —`, String(e));
				} finally {
					remoteRefreshing.delete(key);
				}
			})
		);
	})();
}

/**
 * This host's agents plus every connected machine's, for the list, the
 * stream and notifications. `listAgents` stays local-only: the subscription
 * manager and restart counting talk to this host's herdr alone.
 */
export async function listAllAgents(read = readState()): Promise<AgentSummary[]> {
	const local = await listAgents(read);
	refreshRemoteAgents();
	const remote = [...remoteAgents.values()].flatMap((m) =>
		m.agents.map((a) => ({ ...toSummary(a, m.labels, m.tabs, read), machine: m.label }))
	);
	return remote.length ? sortAgents([...local, ...remote]) : local;
}

/**
 * Every raw agent in one call.
 *
 * `agent.list` returns the whole set, and herdr answers exactly one request per
 * connection — so asking for panes one at a time costs a socket round trip
 * each. Search did that across every pane and spent about a second on 15
 * identical calls.
 */
export async function rawAgents(): Promise<Record<string, unknown>[]> {
	const herdr = getClient();
	const result = await herdr.request<{ agents: Record<string, unknown>[] }>('agent.list');
	return result.agents;
}

export async function rawAgent(
	address: string,
	expectedScope?: string
): Promise<Record<string, unknown> | null> {
	const { machineId, paneId } = parsePane(address);
	const herdr = await clientFor(machineId, expectedScope);
	const result = await herdr.request<{ agents: Record<string, unknown>[] }>('agent.list');
	const agent = result.agents.find((a) => a.pane_id === paneId);
	return agent ? { ...agent, pane_id: address, bordr_read_scope: herdr.sourceScope } : null;
}

/** Wait until herdr lists a newly started pane as an active agent. */
export async function waitForActiveAgent(address: string, budgetMs = 15_000): Promise<boolean> {
	const deadline = Date.now() + budgetMs;
	do {
		try {
			if (await rawAgent(address)) return true;
		} catch {
			// Agent startup can briefly race herdr's registry; keep the bounded wait going.
		}
		await new Promise((resolve) => setTimeout(resolve, 250));
	} while (Date.now() < deadline);
	return false;
}

/**
 * Any pane, agent or not.
 *
 * `agent.list` omits a pane running a plain shell, so a conversation opened
 * on one 404'd. `pane.list` carries every pane and the same fields where an
 * agent exists, so the caller can treat both alike.
 */
export async function rawPane(address: string): Promise<Record<string, unknown> | null> {
	const { machineId, paneId } = parsePane(address);
	const herdr = await clientFor(machineId);
	const result = await herdr.request<{ panes: Record<string, unknown>[] }>('pane.list');
	const pane = result.panes.find((p) => p.pane_id === paneId);
	// Re-addressed on the way out so callers keep working in bordr's ids.
	return pane ? { ...pane, pane_id: address, bordr_read_scope: herdr.sourceScope } : null;
}

export async function readVisible(paneId: string, expectedScope?: string): Promise<string> {
	return readPane(paneId, { source: 'visible' }, expectedScope);
}

/**
 * Read a pane's output.
 *
 * `recent_unwrapped` reaches into scrollback (the visible source is one
 * screenful), and `ansi` keeps the colour agent TUIs use semantically.
 *
 * NB: the socket API spells the source `recent_unwrapped`; the CLI spells
 * the same value `recent-unwrapped`. Sending the CLI form gets an
 * "unknown variant" error back from herdr.
 */
/**
 * Whether the pane is asking for a password right now: its terminal settings
 * on this host, else (another machine, or unreadable) its last screen line.
 */
export async function paneAsksSecret(
	address: string,
	screen: string,
	expectedScope?: string
): Promise<boolean> {
	const { machineId, paneId } = parsePane(address);
	const herdr = await clientFor(machineId, expectedScope);
	if (herdr instanceof CoreClient) {
		const pid = await herdr.localPid(paneId).catch(() => null);
		const asks = pid ? await ttyAsksSecret(pid) : null;
		if (asks !== null) return asks;
	}
	return looksLikePasswordPrompt(screen);
}

export async function readPane(
	address: string,
	opts: { source?: 'visible' | 'recent' | 'recent_unwrapped'; lines?: number; ansi?: boolean } = {},
	expectedScope?: string
): Promise<string> {
	const { machineId, paneId } = parsePane(address);
	const herdr = await clientFor(machineId, expectedScope);
	const params = {
		source: opts.source ?? 'visible',
		format: opts.ansi ? 'ansi' : 'text',
		...(opts.lines ? { lines: opts.lines } : {}),
		...(opts.ansi ? { strip_ansi: false } : {})
	};
	try {
		const result = await herdr.request<{ read?: { text?: string } }>('agent.read', {
			target: paneId,
			...params
		});
		return result.read?.text ?? '';
	} catch (e) {
		// `agent.read` resolves an AGENT, so a pane running a plain shell fails
		// with "agent target … not found". The same screen is readable through
		// the pane surface, which is what a shell pane needs.
		if (!(e instanceof HerdrRequestError) && !(e instanceof Error)) throw e;
		const result = await herdr.request<{ read?: { text?: string } }>('pane.read', {
			pane_id: paneId,
			...params
		});
		return result.read?.text ?? '';
	}
}

/**
 * agent.prompt briefly refuses with "not an active named agent" while a
 * pane's agent is (re)registering — seen live with pi. Bounded retries absorb
 * the startup window without retrying any request herdr accepted.
 */
/**
 * Wait for a pane's screen to go still.
 *
 * herdr says `idle` as soon as a harness process is up, which for every one
 * measured (pi, omp, codex, agy, grok, Claude Code after its trust prompt)
 * is seconds before the input box exists. Text typed into that window is
 * eaten or left queued, so ＋ then typing straight away did nothing. The one
 * signal every harness shares is its screen: it keeps repainting while it
 * starts and goes still once it is ready. `before` is a screen that does
 * not count as ready (the shell we started in); `stableMs` is how long it
 * must hold. Returns false if the budget ran out.
 */
export async function settleScreen(
	paneId: string,
	options: { before?: string; budgetMs: number; stableMs: number; pollMs?: number }
): Promise<boolean> {
	const poll = options.pollMs ?? 400;
	const started = Date.now();
	let previous: string | null = null;
	let stableSince = Date.now();
	while (Date.now() - started < options.budgetMs) {
		let now: string;
		try {
			now = await readVisible(paneId);
		} catch {
			await new Promise((r) => setTimeout(r, poll));
			continue;
		}
		if (now === previous) {
			if (now !== options.before && Date.now() - stableSince >= options.stableMs) return true;
		} else {
			previous = now;
			stableSince = Date.now();
		}
		await new Promise((r) => setTimeout(r, poll));
	}
	return false;
}

/**
 * Core types into whatever is on screen unless the program reports itself
 * blocked, and copilot reports `idle` under its folder-trust dialog (hc
 * 0.1.18), where Enter answers "Yes". A dialog is refused here as the TUI
 * refuses a blocked agent: a picker with a highlighted option. A numbered
 * list in the agent's last reply has none.
 *
 * Not `menuFooter`: pi's start screen is short enough that its key-hint row
 * ("escape interrupt · ctrl+c/ctrl+d clear/exit · …") reads as a menu
 * footer, and refused pi's first message (measured, hc 0.1.18). A menu with
 * no readable highlight is left to core's own blocked check.
 */
export function dialogOnScreen(visible: string): boolean {
	return parsePicker(visible)?.options.some((option) => option.selected) ?? false;
}

/** An unreadable screen leaves the decision to core's own blocked check. */
async function refuseOpenDialog(address: string, expectedScope?: string): Promise<void> {
	const visible = await readVisible(address, expectedScope).catch(() => '');
	if (dialogOnScreen(visible)) {
		throw new HerdrRequestError(
			'agent_blocked',
			'a dialog is open on screen: answer it before sending a message'
		);
	}
}

/**
 * A send that may have gone, or has gone in part, so it must not be handed
 * back to be sent again. Either herdr did not confirm the text in time (core
 * holds a send while the terminal has a half-typed line, so it often lands
 * later), or a `!` command is typed and its Enter did not go. A timeout before
 * that (the dialog check, the agent lookup, the `!` keystroke) means nothing
 * went out.
 */
export class SendNotConfirmedError extends Error {
	/** Set where "it may still arrive" would be untrue: the sender is told this instead. */
	userMessage?: string;
}

function enterNotSent(cause: unknown): SendNotConfirmedError {
	const reason = cause instanceof Error ? cause.message : String(cause);
	const message = `The command is typed in that terminal but Enter was not sent: ${reason}. Check the terminal and press Enter there instead of sending again.`;
	const notSent = new SendNotConfirmedError(message, { cause });
	notSent.userMessage = message;
	return notSent;
}

async function sendingText(call: Promise<unknown>): Promise<void> {
	try {
		await call;
	} catch (e) {
		if (e instanceof Error && /request timed out/.test(e.message))
			throw new SendNotConfirmedError(e.message, { cause: e });
		throw e;
	}
}

/**
 * Sent straight away. A settle here (waiting for the screen to hold still
 * before typing) cost every message a second on a still screen and up to
 * eight on a busy one, for a window that only exists in the seconds after
 * a harness starts — and the new-agent route already waits that window out
 * before it hands the pane over.
 */

export async function promptAgent(
	address: string,
	text: string,
	expectedScope?: string
): Promise<void> {
	const { machineId, paneId } = parsePane(address);
	const herdr = await clientFor(machineId, expectedScope);
	if (herdr instanceof CoreClient) await refuseOpenDialog(address, expectedScope);
	/**
	 * A leading `!` is a MODE SWITCH, not text.
	 *
	 * `agent.prompt` writes its text under bracketed paste, so a harness
	 * receives `!pwd` as pasted characters and answers it as a question —
	 * measured live: Claude Code replied "…branch feat/rich-transcript,
	 * clean. What next?" instead of running anything. The `!` has to arrive as
	 * a keystroke first, which flips the input into its shell mode (verified
	 * by the prompt row changing from `❯` to a pink `!`), and only then is the
	 * command pasted and submitted.
	 */
	const shell = text.startsWith('!');
	if (shell) {
		await herdr.request('pane.send_text', { pane_id: paneId, text: '!' });
		// The TUI redraws before it will accept the rest.
		await new Promise((r) => setTimeout(r, 250));
		text = text.slice(1);
		// `!` alone has nothing to run; leave the mode open for the next send.
		if (!text.trim()) return;
		// Core holds a paste for ~3 s after anyone types, and the `!` was typing.
		// Typed keystrokes are not held, so the command goes the same way.
		if (herdr instanceof CoreClient) {
			// Not `${text}\r`: Claude Code reads a long burst as a paste, and a
			// `\r` inside a paste is a newline, so the command sat there unsent
			// and the next message was typed underneath it. Enter goes on its own.
			await sendingText(herdr.request('pane.send_text', { pane_id: paneId, text }));
			// The command is in the input from here on. Handed back and sent
			// again, it would be typed twice and Enter would run both, joined.
			try {
				await new Promise((r) => setTimeout(r, 300));
				// A dialog that opened in that pause would take the Enter as its
				// answer. Stricter than `dialogOnScreen`, and an unreadable screen
				// stops it too: this Enter is a raw key that skips core's own
				// blocked check, so a menu with no readable highlight, under which
				// core reports idle, would take it. `parsePicker` needs a footer or
				// a highlight, so a numbered list in a reply does not count.
				const visible = await readVisible(address, expectedScope);
				if (parsePicker(visible)) throw new Error('a dialog is open on screen');
				if (await herdr.blocksEnter(paneId)) throw new Error('the terminal is blocked');
				// Typed, not `pane.send_keys`: core holds a key press for seconds
				// after typed text. A `\r` on its own, after a pause, is Enter.
				await herdr.request('pane.send_text', { pane_id: paneId, text: '\r' });
			} catch (e) {
				throw enterNotSent(e);
			}
			return;
		}
	}
	try {
		const registration = await rawAgent(address).catch(() => null);
		await promptWithPaneFallback({
			sendNamed: () => sendingText(herdr.request('agent.prompt', { target: paneId, text })),
			sendPane: async () => {
				await sendingText(herdr.request('pane.send_text', { pane_id: paneId, text }));
				await sendingText(herdr.request('pane.send_keys', { pane_id: paneId, keys: ['enter'] }));
			},
			launchPending: registration?.launch_pending === true
		});
	} catch (e) {
		// A shell pane has no agent to prompt; typing the line and pressing
		// enter is the same gesture, and is what the key strip already does.
		if (e instanceof Error && /agent target .* not found/.test(e.message)) {
			await sendingText(herdr.request('pane.send_text', { pane_id: paneId, text }));
			await sendingText(herdr.request('pane.send_keys', { pane_id: paneId, keys: ['enter'] }));
			return;
		}
		throw e;
	}
}

/** herdr-core's cap on one `terminal.put`. */
export const MAX_REMOTE_FILE_BYTES = 8 * 1024 * 1024;

/**
 * Copy a file to the machine a pane runs on, and say where it landed there.
 * Null for a pane on this host, which reads bordr's own disk.
 *
 * An upload used to be spooled here and its path handed to the agent
 * whatever machine that agent was on, so a session on another machine was
 * told to read a file that only existed on this one.
 */
export async function putFile(
	address: string,
	name: string,
	bytes: Buffer,
	expectedScope?: string
): Promise<string | null> {
	const { machineId, paneId } = parsePane(address);
	if (!machineId) return null;
	const herdr = await clientFor(machineId, expectedScope);
	if (!(herdr instanceof CoreClient)) {
		throw new HerdrRequestError(
			'unsupported',
			'files can only be sent to a machine running herdr-core'
		);
	}
	const put = await herdr.request<{ path?: unknown }>(
		'pane.put_file',
		{ pane_id: paneId, name, data: bytes.toString('base64') },
		// Megabytes over a relayed link, not a keystroke.
		60_000
	);
	return typeof put.path === 'string' && put.path ? put.path : null;
}

/**
 * Send keys to a pane, wherever it lives.
 *
 * Routes used to hand `params.pane` straight to `agent.send_keys`, which is
 * bordr's address rather than herdr's — a remote pane failed with "agent
 * target tm-dev/w9:p1 not found". Going through here means a route never has
 * to know a machine exists.
 */
/**
 * Put text into the pane's own input line, as typing does.
 *
 * No Enter, no bracketed paste: this is the channel terminal mode types
 * through, so what you type appears where the harness puts what YOU type —
 * its input box — rather than in a separate field bordr owns.
 */
export async function sendText(
	address: string,
	text: string,
	expectedScope?: string
): Promise<void> {
	const { machineId, paneId } = parsePane(address);
	const herdr = await clientFor(machineId, expectedScope);
	await herdr.request('pane.send_text', { pane_id: paneId, text });
}

export async function sendKeys(
	address: string,
	keys: string[],
	expectedScope?: string
): Promise<void> {
	const { machineId, paneId } = parsePane(address);
	const herdr = await clientFor(machineId, expectedScope);
	try {
		await herdr.request('agent.send_keys', { target: paneId, keys });
	} catch (e) {
		// `agent.send_keys` resolves an AGENT, so a pane running a plain shell
		// fails with "agent target … not found". The pane surface takes the
		// same keys, which is what a shell pane needs.
		if (!(e instanceof Error)) throw e;
		await herdr.request('pane.send_keys', { pane_id: paneId, keys });
	}
}

/** Cached briefly: every inbox poll would otherwise ping herdr. */
let compatCache: { at: number; value: Compatibility } | undefined;
/** Last level written to the server log, so only the first result and changes appear. */
let loggedLevel: Compatibility['level'] | undefined;

/**
 * The shape every "herdr is down" report uses — checkCompatibility's own
 * failure path and the projector's, so the phone sees one banner whichever
 * call noticed first.
 */
export function unreachableCompatibility(cause: unknown): Compatibility {
	const detail = cause instanceof Error ? cause.message : String(cause);
	return {
		level: 'unreachable',
		version: null,
		protocol: null,
		session: sessionName(socketPath()),
		message: `herdr is not reachable: ${detail}`
	};
}

function logCompatibility(value: Compatibility): void {
	if (value.level === loggedLevel) return;
	loggedLevel = value.level;
	const summary =
		value.message ??
		(value.backend === 'core'
			? `herdr-core ${value.version ?? '?'}, API generation ${CORE_GENERATION}`
			: `herdr ${value.version ?? '?'} speaks protocol ${value.protocol ?? '?'}`);
	console.log(`bordr: herdr compatibility ${value.level} — ${summary}`);
}

export async function checkCompatibility(): Promise<Compatibility> {
	if (compatCache && Date.now() - compatCache.at < 30_000) return compatCache.value;
	try {
		const pong = await getClient().request<{ version?: unknown; protocol?: unknown }>('ping');
		const value = { ...judgeCompatibility(pong), session: sessionName(socketPath()) };
		compatCache = { at: Date.now(), value };
		logCompatibility(value);
		return value;
	} catch (e) {
		// Never cached: a cached failure would keep "herdr is not running" on
		// every phone for up to 30 s after herdr came back. A failed ping is
		// cheap (connection refused), so re-asking each time costs nothing.
		compatCache = undefined;
		const value = unreachableCompatibility(e);
		logCompatibility(value);
		return value;
	}
}

/**
 * How long a dialog herdr never flagged is given to redraw. This is the flat
 * wait every answer had before there was a signal to end it on.
 */
const UNFLAGGED_WAIT_MS = 500;

/**
 * Give an answered dialog time to go away before it is read again.
 *
 * A quick redraw is read at once, and a slow one (a busy machine) is given up
 * to `budgetMs` instead of being read too early and reported unconfirmed,
 * which left the card up showing the question just answered. The evidence is
 * `answerLanded`'s; this only says where a pane's status is read from.
 */
export async function settleAfterAnswer(
	address: string,
	budgetMs: number,
	expectedScope?: string,
	/** Whether the screen has moved on from the question that was answered. */
	moved?: () => Promise<boolean>,
	pollMs = 60
): Promise<void> {
	const { machineId, paneId } = parsePane(address);
	const isBlocked = async () => {
		// The pane's own herdr, checked against the scope the answer was sent
		// under. Core is asked about the one terminal: its `agent.list` builds
		// the whole view, and for a machine it links that can mean a remote
		// session lookup on every poll.
		const herdr = await clientFor(machineId, expectedScope);
		if (herdr instanceof CoreClient) return herdr.isBlocked(paneId);
		const { agents } = await herdr.request<{ agents: Record<string, unknown>[] }>('agent.list');
		return agents.find((agent) => agent.pane_id === paneId)?.agent_status === 'blocked';
	};
	await waitUntil(answerLanded(isBlocked, moved), budgetMs, pollMs);
}

/**
 * The check `settleAfterAnswer` polls: has the answer landed?
 *
 * The screen is the signal every harness shares, and it decides: the question
 * gone, a different one in its place, or the tick asked for. It has to say so
 * on two polls running, because one read can catch a redraw half-drawn (blank,
 * or a few rows of the list) before the same question comes back.
 *
 * herdr's `blocked` only corroborates, and only where it applies. It flags
 * Claude Code's dialogs but not every harness's (pi asks while herdr still
 * says `working`), so "not blocked" means something only once herdr has been
 * seen to say `blocked`. Then it spares the second look, but it never stands
 * in for the first: the status can flip before the redraw, and a pane missing
 * from herdr's list reads the same as one no longer blocked. A dialog herdr
 * never flagged gets the old flat wait instead, since ending on its first
 * "not blocked" would read the screen before the redraw and report an answer
 * that landed as unconfirmed.
 */
export function answerLanded(
	isBlocked: () => Promise<boolean>,
	moved?: () => Promise<boolean>,
	unflaggedMs = UNFLAGGED_WAIT_MS,
	now: () => number = Date.now
): () => Promise<boolean> {
	const started = now();
	let wasBlocked = false;
	// herdr's latest answer: null until it gives one, and again when it cannot.
	let blocked: boolean | null = null;
	let asking: Promise<void> | null = null;
	let movedLastPoll = false;
	return async () => {
		// One status call in flight at most, and not waited on while there is a
		// screen to read: stalled, it must not hold back what the screen shows.
		const status = (asking ??= isBlocked()
			.then(
				(answer) => {
					blocked = answer;
					wasBlocked ||= answer;
				},
				() => {
					blocked = null;
				}
			)
			.finally(() => {
				asking = null;
			}));
		const flatWaitOver = () => !wasBlocked && now() - started >= unflaggedMs;
		if (!moved) {
			await status;
			return (wasBlocked && blocked === false) || flatWaitOver();
		}
		// A screen that could not be read is no signal, and breaks the run of two.
		const movedNow = await moved().catch(() => false);
		const unblocked = wasBlocked && blocked === false;
		if (movedNow && (movedLastPoll || unblocked)) return true;
		movedLastPoll = movedNow;
		// A flagged dialog that went before the first poll looks unflagged from
		// here. It ends on the screen like any other, or on the flat wait main
		// always gave it.
		return flatWaitOver();
	};
}

/**
 * Ask `done` every `pollMs` until it says yes or `budgetMs` runs out; a throw
 * is a no. Nothing is asked once the time is up, and a check still in flight
 * then is left behind rather than waited for: a stalled socket has a
 * ten-second timeout of its own, which must not hold a half-second wait open.
 */
export async function waitUntil(
	done: () => Promise<boolean>,
	budgetMs: number,
	pollMs: number
): Promise<boolean> {
	const deadline = Date.now() + budgetMs;
	const left = () => deadline - Date.now();
	while (left() > 0) {
		await new Promise((r) => setTimeout(r, Math.min(pollMs, left())));
		if (left() <= 0) return false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		// Decided by the timer firing, not by the clock afterwards: a timer a
		// millisecond early must not start another check beside one still in flight.
		const outOfTime = new Promise<'out of time'>((resolve) => {
			timer = setTimeout(() => resolve('out of time'), left());
		});
		try {
			const answer = await Promise.race([done(), outOfTime]);
			if (answer === 'out of time') return false;
			if (answer) return true;
		} catch {
			// a failed read is not a signal; the deadline still holds
		} finally {
			clearTimeout(timer);
		}
	}
	return false;
}

/** Tell herdr-core a person has seen this turn, so herdr-app stops showing it done. */
export async function shareSeen(address: string, seq: number): Promise<void> {
	const { machineId, paneId } = parsePane(address);
	// Another machine core links has its own client, scoped to it; a TUI
	// machine's forward is a HerdrClient, and the TUI has no such label.
	const herdr = machineId ? (await ensureConnection(machineId))?.client : getClient();
	if (!(herdr instanceof CoreClient)) return;
	await herdr.markSeen(paneId, seq);
}

export { HerdrRequestError } from './client';
