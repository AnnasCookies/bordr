import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { HerdrClient, HerdrRequestError } from './client';
import { CORE_GENERATION } from './compat';
import { coreCall, corePaint, coreSubscribe, coreType } from './core-wire';
import {
	agentBehind,
	isTranscript,
	pickPiSession,
	piSessionDir,
	sessionForProcess
} from './core-session';
import { paintToScreen } from './paint';
import type { HerdrEvent } from './protocol';

/**
 * herdr-core (`hc`) behind the TUI herdr's method names.
 *
 * Everything above the herdr layer speaks the TUI's socket API (`agent.list`,
 * `pane.read`, `pane.send_keys`, ...). Core has terminals, not panes; the
 * workspaces and tabs are herdr-app's, kept in core's `herdr-app` document.
 * This client answers the TUI calls bordr makes from those, so the routes,
 * the tree, push and the projector work unchanged. Layout edits (split, swap,
 * zoom, ratios), worktrees and config reload have no core
 * equivalent and fail with `unsupported`; the UI hides them on core.
 *
 * shortcut: terminals on core's other machines (`tm-dev/t1`) are left out —
 * their transcripts live on that machine; add them through `on` when needed.
 */

export interface CoreTerminal {
	address: string;
	name?: string | null;
	cwd?: string;
	title?: string;
	cols?: number;
	rows?: number;
	pid?: number | null;
	parent?: string | null;
	state?: string;
	turn?: number;
	labels?: Record<string, string>;
	foreground?: { pid?: number; name?: string; argv?: string[]; cwd?: string } | null;
	status?: { app?: string; state?: string; kind?: string | null; msg?: string } | null;
	reported?: boolean;
}

interface Space {
	id?: string;
	name?: string;
	folder?: string;
	/** Set (and the id prefixed `<machine>/`) on another machine's space. */
	machine?: string | null;
	tabs?: Array<{ id?: string; name?: string; root?: unknown }>;
}

/** Harnesses bordr starts or reads; core's `status.app` spells some differently. */
const KINDS = new Set([
	'agy',
	'claude',
	'codex',
	'copilot',
	'cursor',
	'gemini',
	'grok',
	'opencode',
	'pi',
	'omp'
]);

/** `status.app` words that are not bordr's name for the harness (hc 0.1.18). */
const APPS: Record<string, string> = { antigravity: 'agy', 'grok-build': 'grok' };

export function agentKind(t: CoreTerminal): string {
	const reported = (t.status?.app ?? '').replace(/-(code|cli)$/, '');
	const app = APPS[t.status?.app ?? ''] ?? reported;
	if (KINDS.has(app)) return app;
	// Before a harness reports (copilot reported nothing on hc 0.1.15) it is
	// known by what runs now. Not by the launch argv: a kept terminal's lost
	// agent becomes a shell.
	const kind = programKind(t.foreground?.argv);
	if (kind) return kind;
	const exe = baseName(t.foreground?.name ?? '');
	if (KINDS.has(exe)) return exe;
	return t.reported && app ? app : '';
}

/**
 * This host's terminal with the agent behind a wrapper or a shell put in
 * front, so its kind, transcript and status all follow the agent itself
 * (core-session.ts agentBehind). A foreground that is already an agent is
 * left alone.
 */
export function agentInFront(
	t: CoreTerminal,
	behind: typeof agentBehind = agentBehind
): CoreTerminal['foreground'] {
	const fg = t.foreground;
	if (!fg?.pid || programKind(fg.argv) || KINDS.has(baseName(fg.name ?? ''))) return fg;
	const inner = behind(fg.pid, programKind);
	return inner ? { ...fg, pid: inner.pid, name: inner.name, argv: inner.argv } : fg;
}

/**
 * The harness an argv runs. npm-installed ones (copilot) run as
 * `node /path/to/copilot`, so their foreground name is `node-MainThread`.
 */
function programKind(argv: string[] | null | undefined): string {
	const first = baseName(argv?.[0] ?? '');
	if (KINDS.has(first)) return first;
	if (/^(node|bun|deno)$/.test(first)) {
		const script = baseName(argv?.[1] ?? '');
		if (KINDS.has(script)) return script;
	}
	return '';
}

function baseName(path: string): string {
	return (path.split(/[\\/]/).pop() ?? '').replace(/\.(exe|cmd|js|mjs|cjs)$/i, '');
}

const SETTLE_DELAYS = [250, 500, 1_000, 1_500, 2_000, 2_500, 3_000];

/**
 * Retry only core's refusal to type while a program's start-up output is
 * still moving (`unavailable`, "is still starting: its output has not
 * settled"; hc 0.1.18). Core says nothing was typed, so a retry cannot send
 * twice. It is the core twin of the TUI's registration refusal
 * (prompt-retry.ts): codex hit it on the first message after starting.
 */
export async function sendOnceSettled<T>(
	send: () => Promise<T>,
	sleep: (ms: number) => Promise<unknown> = (ms) => new Promise((r) => setTimeout(r, ms)),
	delays: readonly number[] = SETTLE_DELAYS
): Promise<T> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await send();
		} catch (e) {
			const starting =
				e instanceof HerdrRequestError &&
				e.code === 'unavailable' &&
				/is still starting/.test(e.message);
			if (!starting || attempt >= delays.length) throw e;
			await sleep(delays[attempt]);
		}
	}
}

let shellCache: string | undefined;

/**
 * The user's login shell from the password database, as a terminal would
 * start. Not `os.userInfo().shell`: Bun answers that from $SHELL, which is
 * whatever started bordr. `getent` also covers users not in /etc/passwd.
 */
export function loginShell(): string {
	if (shellCache !== undefined) return shellCache;
	const uid = process.getuid?.();
	let shell = '';
	if (uid !== undefined) {
		const entry = spawnSync('getent', ['passwd', String(uid)], { encoding: 'utf8', timeout: 2000 });
		shell = entry.status === 0 ? (entry.stdout.trim().split(':')[6] ?? '') : '';
	}
	shell ||= process.env.SHELL ?? '';
	// A service account's shell refuses logins; such a user gets agents run directly.
	shellCache = /\/(nologin|false)$/.test(shell) ? '' : shell;
	return shellCache;
}

/**
 * Run an agent through the user's interactive login shell, as if typed there.
 *
 * A TUI pane starts its agent inside the user's shell, so the agent gets
 * what that shell's config exports (API keys among it). Core runs argv
 * directly with its own environment: under systemd that is the user
 * manager's, so omp once started "No API key found".
 *
 * bash and zsh are given `"$@"`, not `exec`. For a plain command bash still
 * execs it as the last thing in `-c`, so core sees the agent itself as the
 * foreground program. A shell function of the agent's name now runs, and
 * keeps the shell as the parent: a hang-up reaches the agent through it.
 * fish keeps `exec $argv`, and fish's `exec` skips a function of the same
 * name, so a fish user gets the plain command. A shell this cannot pass
 * arguments through safely runs the agent directly.
 */
export function viaLoginShell(argv: string[], shell: string): string[] {
	const name = baseName(shell);
	if (!shell.startsWith('/') || !argv.length) return argv;
	if (name === 'fish') return [shell, '-l', '-i', '-c', 'exec $argv', ...argv];
	// `$0` is the agent's name, so `$@` is exactly argv. No `exec`: a shell
	// function of that name (its own temp folder, environment or memory)
	// runs, as when the agent is typed at a prompt.
	if (/^(bash|zsh|sh|dash|ksh|mksh)$/.test(name))
		return [shell, '-l', '-i', '-c', '"$@"', argv[0], ...argv];
	return argv;
}

/**
 * Core's program-reported words onto bordr's. `error` needs a person as much
 * as `blocked` does. A `done` someone has already looked at (herdr-app's
 * `herdr.seen` label, docs/labels.md) is idle, on every client.
 */
export function agentStatus(t: CoreTerminal): string {
	const state = t.status?.state ?? '';
	if (state === 'error' || state === 'blocked') return 'blocked';
	if (state === 'working') return 'working';
	if (state === 'done') {
		const seen = Number(t.labels?.['herdr.seen']);
		return Number.isFinite(seen) && seen >= (t.turn ?? 0) ? 'idle' : 'done';
	}
	if (state === 'idle') return 'idle';
	return agentKind(t) ? 'unknown' : '';
}

/** Every terminal herdr-app has placed: terminal → its space and tab. */
export function placements(spaces: Space[]): Map<string, { space: string; tab: string }> {
	const out = new Map<string, { space: string; tab: string }>();
	const walk = (node: unknown, space: string, tab: string) => {
		if (!node || typeof node !== 'object') return;
		const n = node as { content?: { terminal?: unknown }; children?: unknown[] };
		if (typeof n.content?.terminal === 'string') out.set(n.content.terminal, { space, tab });
		for (const child of n.children ?? []) walk(child, space, tab);
	};
	for (const space of spaces)
		for (const tab of space.tabs ?? []) walk(tab.root, space.id ?? '', tab.id ?? '');
	return out;
}

/** Claude Code's pid record, as text from another machine. */
export function claudeSessionId(text: string): string {
	try {
		const id = JSON.parse(text)?.sessionId;
		return typeof id === 'string' ? id : '';
	} catch {
		return '';
	}
}

/** The pid in a Claude session record: it goes back into a shell script, so only a real number. */
export function claudeRecordPid(text: string): number | undefined {
	try {
		const pid = JSON.parse(text)?.pid;
		return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Print the session record of the Claude running as, or under, `pid`.
 *
 * Claude names the record after its own pid. On Linux core reports that pid. On
 * Windows it reports the shell Claude was started from, so the record is found
 * by walking down that shell's children, nearest first, so a Claude a hook or
 * sub-agent started never beats the one in the terminal. The walk takes over a
 * second, so `last` (the pid found last time) is tried before it.
 */
export const claudeRemoteScript = (pid: number, last?: number) =>
	[
		'd="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/sessions"',
		`cat "$d/${pid}.json" 2>/dev/null && exit 0`,
		// shortcut: a Claude killed outright leaves its record, so a new one in the same shell shows the old chat until that file goes.
		...(last && last !== pid ? [`cat "$d/${last}.json" 2>/dev/null && exit 0`] : []),
		'command -v powershell.exe >/dev/null || exit 1',
		// Depth-limited because a reused Windows pid can make the parent links loop.
		`for p in $(powershell.exe -NoProfile -NonInteractive -Command '$all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId; $q = @(${pid}); for ($i = 0; $i -lt 6 -and $q.Count; $i++) { $next = @(); foreach ($p in $all) { if ($q -contains $p.ParentProcessId) { $p.ProcessId; $next += $p.ProcessId } }; $q = $next }' | tr -d '\\r'); do cat "$d/$p.json" 2>/dev/null && exit 0; done`,
		'exit 1'
	].join('\n');

/**
 * What a remote agent's process holds open, for `openTranscript`: home, the
 * process's own links, `--`, then the links of what runs below it, three
 * levels down. codex 0.179 running with its app-server daemon (seen
 * 2026-12-23) keeps the transcript in that daemon, below its own process,
 * and makes its own /proc unreadable, so the file is only found below it.
 * `pid` is an integer from core, never text.
 */
export const OPEN_FILES_SCRIPT = (pid: number) =>
	[
		'echo "$HOME"',
		`for f in /proc/${pid}/fd/*; do readlink "$f"; done`,
		'echo --',
		`level=${pid}; for depth in 1 2 3; do next=$(for p in $level; do cat /proc/$p/task/*/children 2>/dev/null; done); for p in $next; do for f in /proc/$p/fd/*; do readlink "$f"; done; done; level=$next; done`
	].join('; ');

/**
 * The transcript in an `OPEN_FILES_SCRIPT` listing. The process's own file
 * wins; below it, only a single transcript counts, as several would be some
 * other session's as likely as this one's. The one found before (`known`)
 * still counts while it is among them: a sub-agent's file opening beside it
 * must not lose the conversation.
 */
export function openTranscript(kind: string, text: string, known = ''): string {
	const [home, ...rest] = text.split('\n').map((line) => line.trim());
	const dir = { codex: '.codex/sessions/', omp: '.omp/agent/sessions/', pi: '.pi/agent/sessions/' }[
		kind
	];
	if (!home?.startsWith('/') || !dir) return '';
	const ours = (link: string) => isTranscript(link, [`${home}/${dir}`]);
	const cut = rest.indexOf('--');
	const own = (cut === -1 ? rest : rest.slice(0, cut)).find(ours);
	if (own) return own;
	const below = new Set((cut === -1 ? [] : rest.slice(cut + 1)).filter(ours));
	if (below.size === 1) return [...below][0];
	return known && below.has(known) ? known : '';
}

/**
 * The process to find a terminal's session from: its foreground program, or
 * when core cannot read that (codex 0.179 with its app-server daemon makes
 * its /proc root-owned, so core reports no foreground at all) the terminal's own program, searched below.
 * Only for the harnesses found by the file they hold open: pi's is matched by
 * start time, and the shell's start time would match the wrong one.
 */
function sessionPid(t: CoreTerminal, kind: string): number | undefined {
	if (t.foreground?.pid) return t.foreground.pid;
	return kind === 'codex' || kind === 'omp' ? (t.pid ?? undefined) : undefined;
}

/**
 * What pi's session needs from its machine, one fact per line: home, the
 * process's folder, `btime starttime` (seconds, clock ticks), then the
 * names in pi's folder for it. `pid` is an integer from core, never text.
 */
const PI_REMOTE_SCRIPT = (pid: number) =>
	[
		'echo "$HOME"',
		`d=$(readlink /proc/${pid}/cwd); echo "$d"`,
		`echo "$(awk '/^btime/{print $2}' /proc/stat) $(cut -d')' -f2- /proc/${pid}/stat | awk '{print $20}')"`,
		`ls "$HOME/.pi/agent/sessions/--$(printf '%s' "$d" | sed 's|^/||; s|/|-|g')--"`
	].join('; ');

/** pi's session from PI_REMOTE_SCRIPT's answer, by the same rule as here. */
export function remotePiSession(text: string): string {
	const [home, cwd, clock, ...names] = text.split('\n').map((line) => line.trim());
	const [btime, ticks] = (clock ?? '').split(' ').map(Number);
	if (
		!home?.startsWith('/') ||
		!cwd?.startsWith('/') ||
		!Number.isFinite(btime) ||
		!Number.isFinite(ticks)
	)
		return '';
	// shortcut: assumes CLK_TCK is 100 there too, as on every mainstream Linux build.
	const name = pickPiSession(names, btime * 1000 + ticks * 10);
	return name ? `${piSessionDir(`${home}/.pi/agent/sessions`, cwd)}/${name}` : '';
}

/** Where terminals herdr-app never placed (an agent's helpers, `hc run`) are filed. */
const OTHER_SPACE = 'core-other';
const OTHER_TAB = 'core-other:1';

interface View {
	terminals: CoreTerminal[];
	spaces: Space[];
	placed: Map<string, { space: string; tab: string }>;
}

export class CoreClient extends HerdrClient {
	readonly backend = 'core';
	/** `<name>/` for a machine core links, '' for this host. */
	private readonly prefix: string;
	/** Remote session lookups by pid: one `machine.exec` per agent, not per poll. */
	private readonly remoteSessions = new Map<number, { value: string; at: number; last?: number }>();

	constructor(
		socketPath: string,
		timeoutMs?: number,
		sourceScope = '',
		/** Another machine core links, named as core names it; '' for this host. */
		readonly machine = ''
	) {
		super(socketPath, timeoutMs, sourceScope);
		this.prefix = machine ? `${machine}/` : '';
	}

	/**
	 * Start a harness in a terminal of its own and return its address.
	 * herdr-app shows only terminals labelled `herdr.space=<id>`: the space
	 * already open on this folder, else a new id, which Herdr turns into a
	 * space named after the folder. Without it the terminal stays hidden and
	 * bordr lists it under "Other". `herdr.seen=0` is what herdr-app's
	 * docs/labels.md asks of a client that starts a terminal.
	 */
	async startAgent(
		kind: string,
		cwd: string,
		args: string[] = [],
		shell?: string
	): Promise<string> {
		// codex otherwise hands its turns to a shared app-server daemon: its
		// commands run outside this terminal (hc's manual) and the daemon, not
		// the terminal's process, holds the rollout bordr reads.
		const flags = kind === 'codex' && !args.includes('--no-daemon') ? ['--no-daemon'] : [];
		const space = await this.spaceFor(cwd);
		if (this.machine) {
			// The other core picks its own shell. Only fixed harness names and
			// flags go to its prompt, which may be PowerShell or a Unix shell.
			if (!KINDS.has(kind) || args.length) {
				throw new HerdrRequestError('unsupported', 'Unsupported remote harness or arguments');
			}
			const pane = await this.runInSpace(space, cwd);
			await sendOnceSettled(() =>
				this.call('terminal.send', {
					terminal: this.prefix + pane,
					text: [kind, ...flags].join(' ')
				})
			);
			return pane;
		}
		return this.runInSpace(
			space,
			cwd,
			viaLoginShell([kind, ...flags, ...args], shell ?? loginShell())
		);
	}

	// Without herdr.tab the app gives the terminal a new tab. With no argv
	// core starts the selected machine's own shell.
	private async runInSpace(space: string, cwd?: string, argv?: string[]): Promise<string> {
		const result = await this.call<{ address?: string; terminal?: { address?: string } }>(
			'terminal.run',
			{
				...(this.machine ? { on: this.machine } : {}),
				argv,
				cwd,
				no_parent: true,
				labels: { 'herdr.seen': '0', 'herdr.space': space }
			},
			60_000
		);
		const address = result.address ?? result.terminal?.address;
		if (!address) throw new HerdrRequestError('protocol_error', 'terminal.run returned no address');
		return address.startsWith(this.prefix) ? address.slice(this.prefix.length) : address;
	}

	/** A fresh space id per folder for a minute, so two quick starts there share one space. */
	private freshSpaces = new Map<string, { id: string; at: number }>();

	/**
	 * This machine's own id (no `<machine>/` prefix) for the space on `cwd`, else
	 * a fresh one. A space a live terminal there sits in comes first: the doc's
	 * `folder` is where the space was made, and goes stale once its terminals
	 * move on.
	 */
	private async spaceFor(cwd: string): Promise<string> {
		const view = await this.view().catch(() => null);
		const spaces = view?.spaces ?? [];
		const mine = (s: Space) =>
			this.prefix
				? s.machine === this.machine ||
					!!s.id?.startsWith(this.prefix) ||
					(!s.machine && !s.id?.includes('/'))
				: !s.machine && !s.id?.includes('/');
		const owned = new Set(spaces.filter((s) => s.id && mine(s)).map((s) => s.id!));
		const here = view?.terminals
			.filter((t) => t.state === 'live' && (t.foreground?.cwd ?? t.cwd) === cwd)
			.map((t) => this.where(view, t).space)
			.find((space) => owned.has(space));
		const id = here ?? spaces.find((s) => s.id && s.folder === cwd && owned.has(s.id))?.id;
		if (id) return id.slice(id.lastIndexOf('/') + 1);
		const recent = this.freshSpaces.get(cwd);
		if (recent && Date.now() - recent.at < 60_000) return recent.id;
		const fresh = `sp${randomBytes(16).toString('hex')}`;
		this.freshSpaces.set(cwd, { id: fresh, at: Date.now() });
		return fresh;
	}

	private call<T>(method: string, params: unknown = {}, timeoutMs?: number): Promise<T> {
		return coreCall<T>(this.socketPath, method, params, timeoutMs);
	}

	private async view(): Promise<View> {
		const [list, doc] = await Promise.all([
			this.call<{ terminals?: CoreTerminal[] }>('terminal.list'),
			this.call<{ value?: { spaces?: Space[] } | null }>('doc.get', {
				name: 'herdr-app',
				...(this.machine ? { on: this.machine } : {})
			}).catch(() => ({ value: null }))
		]);
		const spaces = doc.value?.spaces ?? [];
		// This client's machine only, in that machine's own addresses (`t7`).
		const own = (address: string) =>
			this.prefix ? address.startsWith(this.prefix) : !address.includes('/');
		const bare = (address: string) => address.slice(this.prefix.length);
		const terminals = (list.terminals ?? [])
			.filter((t) => own(t.address))
			.map((t) => ({
				...t,
				address: bare(t.address),
				parent: t.parent && own(t.parent) ? bare(t.parent) : null
			}));
		if (this.prefix) await this.lookUpRemoteSessions(terminals);
		else for (const t of terminals) t.foreground = agentInFront(t);
		return { terminals, spaces, placed: placements(spaces) };
	}

	/**
	 * Sessions for agents on another machine, found there the same way as
	 * here (core-session.ts), through `machine.exec`. Cached per pid; a miss
	 * is asked again after a few seconds, as a new agent writes its record late.
	 */
	private async lookUpRemoteSessions(terminals: CoreTerminal[]): Promise<void> {
		const now = Date.now();
		await Promise.all(
			terminals.map(async (t) => {
				const kind = agentKind(t);
				const pid = sessionPid(t, kind);
				if (!kind || !pid || !Number.isInteger(pid)) return;
				const known = this.remoteSessions.get(pid);
				// Claude's id can change under the same pid: `/clear`, or on Windows a
				// new Claude in the same shell. The others keep theirs for life, but
				// a terminal's own program (no readable foreground) can outlive its
				// agent and start another.
				const wait = !known?.value
					? 10_000
					: kind === 'claude' || !t.foreground?.pid
						? 30_000
						: Infinity;
				if (known && now - known.at < wait) return;
				// Stamped first: a slow look-up must not start again on every refresh.
				this.remoteSessions.set(pid, { value: known?.value ?? '', last: known?.last, at: now });
				const script =
					kind === 'claude'
						? claudeRemoteScript(pid, known?.last)
						: kind === 'pi'
							? PI_REMOTE_SCRIPT(pid)
							: OPEN_FILES_SCRIPT(pid);
				// Unreachable for now: keep what was known, and ask again after the wait.
				let value = known?.value ?? '';
				let last = known?.last;
				try {
					const out = await this.call<{ code?: number | null; stdout?: string }>(
						'machine.exec',
						{ on: this.machine, argv: ['sh', '-c', script], timeout: 10 },
						13_000
					);
					const text = Buffer.from(out.stdout ?? '', 'base64').toString('utf8');
					value =
						kind === 'claude'
							? claudeSessionId(text)
							: kind === 'pi'
								? remotePiSession(text)
								: openTranscript(kind, text, known?.value);
					last = kind === 'claude' ? claudeRecordPid(text) : undefined;
				} catch {
					// see above
				}
				this.remoteSessions.set(pid, { value, last, at: now });
			})
		);
	}

	private where(view: View, t: CoreTerminal): { space: string; tab: string } {
		const placed =
			view.placed.get(t.address) ??
			(t.labels?.['herdr.tab'] && t.labels?.['herdr.space']
				? { space: t.labels['herdr.space'], tab: t.labels['herdr.tab'] }
				: undefined);
		if (placed) return placed;
		// A helper sits with the agent that started it.
		const parent = t.parent ? view.placed.get(t.parent) : undefined;
		return parent ?? { space: OTHER_SPACE, tab: OTHER_TAB };
	}

	/** One terminal as the TUI's `pane.list` / `agent.list` record. */
	private record(view: View, t: CoreTerminal): Record<string, unknown> {
		const { space, tab } = this.where(view, t);
		const kind = agentKind(t);
		const pid = sessionPid(t, kind);
		const session =
			kind && pid
				? this.prefix
					? (this.remoteSessions.get(pid)?.value ?? '')
					: sessionForProcess(kind, pid, t.foreground?.argv)
				: '';
		return {
			pane_id: t.address,
			workspace_id: space,
			tab_id: tab,
			agent: kind,
			agent_status: agentStatus(t),
			state_change_seq: t.turn ?? 0,
			...(session ? { agent_session: { value: session } } : {}),
			name: t.name ?? '',
			// Who started it, so the sidebar can nest sub-agents under their parent.
			...(t.parent ? { parent_pane_id: t.parent } : {}),
			terminal_title: t.title ?? '',
			terminal_title_stripped: t.title ?? '',
			cwd: t.cwd ?? '',
			foreground_cwd: t.foreground?.cwd ?? '',
			focused: false,
			launch_pending: false,
			// What a blocked agent is asking, in its own words. Unused by the TUI path.
			core_status: t.status ?? null
		};
	}

	private async terminal(address: unknown): Promise<CoreTerminal> {
		const result = await this.call<{ terminal?: CoreTerminal } & CoreTerminal>('terminal.get', {
			terminal: String(address ?? '')
		});
		return (result.terminal ?? result) as CoreTerminal;
	}

	/** The machines this core links (`hc machine ls`). */
	async machines(): Promise<Array<{ name: string; target?: string; state?: string }>> {
		const result = await this.call<{
			machines?: Array<{ name: string; target?: string; state?: string }>;
		}>('machine.list');
		return result.machines ?? [];
	}

	/** The pid of this host's terminal's own program (stdin is the terminal); null for another machine's. */
	async localPid(address: string): Promise<number | null> {
		if (this.prefix || address.includes('/')) return null;
		return (await this.terminal(address)).pid ?? null;
	}

	/** Whether this terminal is blocked right now, in the sense `agentStatus` gives the word. */
	async isBlocked(address: string): Promise<boolean> {
		return agentStatus(await this.terminal(this.prefix + address)) === 'blocked';
	}

	/**
	 * Whether core itself would refuse to type here: `blocked`, less a lapsed
	 * sign-in (`auth`), which is no dialog for Enter to answer. Not `isBlocked`:
	 * that counts `error` too, where the turn has ended and the input is free.
	 */
	async blocksEnter(address: string): Promise<boolean> {
		const { status } = await this.terminal(this.prefix + address);
		return status?.state === 'blocked' && status.kind !== 'auth';
	}

	/**
	 * Share "a person looked at it" with herdr-app and other clients
	 * (herdr-app docs/labels.md): write `herdr.seen=<turn>`, only ever raising it.
	 */
	async markSeen(address: string, turn: number): Promise<void> {
		if (address.includes('/')) return;
		address = this.prefix + address;
		const t = await this.terminal(address);
		const seen = Number(t.labels?.['herdr.seen']);
		if (Number.isFinite(seen) && seen >= turn) return;
		await this.call('terminal.label', {
			terminal: address,
			labels: { 'herdr.seen': String(turn) }
		});
	}

	override async request<T = Record<string, unknown>>(
		method: string,
		params: Record<string, unknown> = {},
		timeoutMs?: number
	): Promise<T> {
		const bare = String(params.pane_id ?? params.target ?? '');
		// `mac/t7` is core's address for a terminal on another machine. bordr
		// hands out bare ids and picks the machine itself, so a slash here was
		// never handed out by us.
		if (bare.includes('/')) throw new HerdrRequestError('not_found', `no terminal ${bare}`);
		const target = this.prefix + bare;
		switch (method) {
			case 'ping': {
				const hello = await this.call<{
					version?: string;
					generation?: number;
					core?: { name?: string };
				}>('hello', { generation: CORE_GENERATION });
				return {
					backend: 'core',
					version: hello.version ?? null,
					generation: hello.generation ?? null,
					core_name: hello.core?.name ?? ''
				} as T;
			}
			case 'agent.list': {
				const view = await this.view();
				const agents = view.terminals
					.filter((t) => t.state === 'live' && agentKind(t))
					.map((t) => this.record(view, t));
				return { agents } as T;
			}
			case 'pane.list': {
				const view = await this.view();
				const panes = view.terminals
					.filter((t) => t.state === 'live')
					.map((t) => this.record(view, t));
				return { panes } as T;
			}
			case 'tab.create': {
				const view = await this.view();
				const id = params.workspace_id;
				const space = view.spaces.find((s) => s.id && s.id === id);
				const pane = view.terminals.find(
					(t) =>
						t.state === 'live' && (!bare || t.address === bare) && this.where(view, t).space === id
				);
				// The pane you were on has gone: its folder is no longer known.
				if (bare && !pane) throw new HerdrRequestError('not_found', 'Pane no longer available');
				// Other is a bucket of unplaced terminals. Give the shell a real space.
				const other = id === OTHER_SPACE && pane;
				if (
					!other &&
					(!space?.id ||
						(space.machine && space.machine !== this.machine) ||
						(space.id.includes('/') && (!this.prefix || !space.id.startsWith(this.prefix))))
				) {
					throw new HerdrRequestError('not_found', 'Workspace no longer available');
				}
				const cwd = pane?.foreground?.cwd || pane?.cwd || space?.folder;
				// Not placed yet, but already started for a space: stay with it.
				const wanted = other
					? pane.labels?.['herdr.space'] || 'sp' + randomBytes(16).toString('hex')
					: String(id);
				const label = wanted.slice(wanted.lastIndexOf('/') + 1);
				const pane_id = await this.runInSpace(label, cwd);
				return { root_pane: { pane_id } } as T;
			}
			case 'workspace.list':
			case 'tab.list': {
				const view = await this.view();
				const live = view.terminals.filter((t) => t.state === 'live');
				// herdr-app writes the name it shows on each terminal as `where`
				// ("space / tab"). The doc's `folder` is where the space was made and
				// goes stale once its terminals move on, so it is only the fallback.
				const shown = new Map<string, string>();
				for (const t of live) {
					const where = t.labels?.where?.split(' / ')[0];
					if (where) shown.set(this.where(view, t).space, where);
				}
				const workspaces = view.spaces.map((s, i) => ({
					workspace_id: s.id ?? '',
					label:
						s.name ||
						shown.get(s.id ?? '') ||
						(s.folder ?? '').split('/').filter(Boolean).pop() ||
						'',
					number: i + 1,
					focused: false
				}));
				const tabs = view.spaces.flatMap((s) =>
					(s.tabs ?? []).map((tab, i) => ({
						tab_id: tab.id ?? '',
						workspace_id: s.id ?? '',
						label: tab.name ?? '',
						number: i + 1,
						focused: false
					}))
				);
				if (live.some((t) => this.where(view, t).space === OTHER_SPACE)) {
					workspaces.push({
						workspace_id: OTHER_SPACE,
						label: 'Other',
						number: workspaces.length + 1,
						focused: false
					});
					tabs.push({
						tab_id: OTHER_TAB,
						workspace_id: OTHER_SPACE,
						label: '',
						number: 1,
						focused: false
					});
				}
				return (method === 'workspace.list' ? { workspaces } : { tabs }) as T;
			}
			case 'agent.read':
			case 'pane.read': {
				const visible = (params.source ?? 'visible') === 'visible';
				const lines = visible ? 0 : Number(params.lines ?? 200);
				if (params.format === 'ansi') {
					const paint = await corePaint(this.socketPath, target, lines);
					return { read: { text: paintToScreen(paint) } } as T;
				}
				const result = await this.call<{ text?: string }>('terminal.read', {
					terminal: target,
					lines
				});
				return { read: { text: result.text ?? '' } } as T;
			}
			case 'agent.send_keys':
			case 'pane.send_keys':
				await this.call('terminal.keys', { terminal: target, keys: params.keys });
				return {} as T;
			case 'pane.send_text': {
				const t = await this.terminal(target);
				await coreType(this.socketPath, target, String(params.text ?? ''), {
					cols: t.cols ?? 80,
					rows: t.rows ?? 24
				});
				return {} as T;
			}
			case 'pane.put_file': {
				// Lands beside the terminal on ITS machine, in a folder core removes
				// with the terminal. Types nothing: the caller prompts with the path.
				const put = await this.call<{ path: string }>(
					'terminal.put',
					{ terminal: target, name: params.name, data: params.data },
					timeoutMs
				);
				return { path: put.path } as T;
			}
			case 'agent.prompt': {
				// No `force` at first: typing into a blocked agent can answer its
				// dialog (a permission "Yes"). Core refuses like the TUI did, and the
				// routes already turn `agent_blocked` into "answer it in terminal view".
				const send = (force: boolean) =>
					sendOnceSettled(() =>
						this.call(
							'terminal.send',
							{ terminal: target, text: String(params.text ?? ''), ...(force && { force }) },
							timeoutMs
						)
					);
				try {
					await send(false);
				} catch (e) {
					if (!(e instanceof HerdrRequestError && e.code === 'blocked')) throw e;
					// Except a lapsed sign-in. Claude Code reports itself blocked
					// (`auth`) until it is sent `/login`, so refusing left no way to
					// send it ("t5 is blocked (auth)"; status kind `auth`, hc 0.1.23).
					// promptAgent has already refused a picker it could read on
					// screen. If the status can't be read, the refusal stands.
					const status = await this.terminal(target).then(
						(t) => t.status,
						() => null
					);
					if (status?.state !== 'blocked' || status.kind !== 'auth')
						throw new HerdrRequestError('agent_blocked', e.message);
					await send(true);
				}
				return {} as T;
			}
			case 'pane.process_info': {
				const t = await this.terminal(target);
				const fg = t.foreground;
				return {
					process_info: {
						shell_pid: t.pid ?? null,
						foreground_processes: fg ? [{ pid: fg.pid, name: fg.name, argv: fg.argv }] : []
					}
				} as T;
			}
			case 'pane.close':
				// A pane is a terminal: closing it ends its program, as on the TUI.
				await this.call('terminal.kill', { terminal: target });
				return {} as T;
			default:
				throw new HerdrRequestError('unsupported', `${method} is not available on herdr-core`);
		}
	}

	override async subscribe(
		_subscriptions: Array<Record<string, unknown>>,
		onEvent: (e: HerdrEvent) => void,
		onClose?: () => void
	): Promise<() => void> {
		const { close } = await coreSubscribe(
			this.socketPath,
			(method, params) => {
				const event = translateEvent(method, params);
				if (event) onEvent(event);
			},
			onClose
		);
		return close;
	}
}

/** Core notifications as the TUI events push and the projector listen for. */
export function translateEvent(method: string, params: Record<string, unknown>): HerdrEvent | null {
	if (method === 'missed') return { event: 'pane.updated', data: { type: 'pane.updated' } };
	if (method !== 'event') return null;
	const type = String(params.type ?? '');
	if (type === 'doc') return { event: 'layout.updated', data: { type: 'layout.updated' } };
	const pane_id = String(params.terminal ?? '');
	if (!pane_id || pane_id.includes('/')) return null;
	const named = (event: string, extra: Record<string, unknown> = {}): HerdrEvent => ({
		event,
		data: { type: event, pane_id, ...extra }
	});
	switch (type) {
		case 'created':
		case 'restarted':
			return named('pane.created');
		case 'removed':
			return named('pane.closed');
		case 'finished':
		case 'lost':
			return named('pane.exited');
		case 'status': {
			const data = (params.data ?? {}) as { status?: CoreTerminal['status'] };
			const state = data.status?.state ?? '';
			const agent_status =
				state === 'error'
					? 'blocked'
					: ['idle', 'working', 'blocked', 'done'].includes(state)
						? state
						: 'unknown';
			return named('pane.agent_status_changed', { agent_status });
		}
		default:
			return named('pane.updated');
	}
}
