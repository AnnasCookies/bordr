import { pickerIdentity } from './picker-shortcut';
import type { AgentStatus, AgentSummary, WorkspaceNode } from '#lib/types.js';
import type { AgentOrder, GroupBy, SortBy, TreeKids } from '#lib/prefs.svelte.js';

/**
 * bordr's own look, or Herdr's: its section names and order, status colours and
 * marks. Only the look changes; nesting and sorting are the same either way.
 */
export type Look = 'bordr' | 'herdr';

/** Order statuses appear in the rollup and in status grouping. */
export const STATUS_ORDER: AgentStatus[] = ['blocked', 'working', 'done', 'idle', 'unknown'];
/** Herdr's order: finished work before running work. */
const HERDR_STATUS_ORDER: AgentStatus[] = ['blocked', 'done', 'working', 'idle', 'unknown'];

export function statusOrder(look: Look = 'bordr'): AgentStatus[] {
	return look === 'herdr' ? HERDR_STATUS_ORDER : STATUS_ORDER;
}

/** What Herdr calls each status as a section heading. */
const HERDR_SECTION: Record<string, string> = {
	blocked: 'Needs you',
	done: 'Done',
	working: 'Working',
	idle: 'Idle',
	unknown: 'Other'
};

/** A status as a section heading: Herdr's name, or bordr's plain status word. */
export function sectionLabel(status: string, look: Look = 'bordr'): string {
	if (look === 'herdr') return HERDR_SECTION[status] ?? 'Other';
	return status === 'blocked' ? 'needs you' : status;
}

/** Herdr's priority-mode attention queue, highest first. */
const ATTENTION_PRIORITY: Record<string, number> = {
	blocked: 4,
	done: 3,
	working: 2,
	idle: 1,
	unknown: 0
};

/**
 * Compare two agents exactly as Herdr's priority mode does.
 *
 * A newer state change wins within one status. Returning zero after that is
 * deliberate: modern JS sorting is stable, so a complete tie keeps Herdr's
 * workspace, tab and pane order instead of inventing an alphabetical one.
 */
export function compareAgentPriority(
	a: { status: string; seq: number; since?: number },
	b: { status: string; seq: number; since?: number }
): number {
	// Herdr: rank, then how recently the status changed, then the change counter.
	return (
		(ATTENTION_PRIORITY[b.status] ?? 0) - (ATTENTION_PRIORITY[a.status] ?? 0) ||
		(b.since ?? 0) - (a.since ?? 0) ||
		b.seq - a.seq
	);
}

/** A sub-agent is never `done`: it reports to its parent, and the parent's done is the news. */
export function familyStatus(agent: { status: string; parentPaneId?: string }): string {
	return agent.parentPaneId && agent.status === 'done' ? 'idle' : agent.status;
}

export interface AgentGroup {
	key: string;
	/** Left-hand label, in the group header. */
	left: string;
	/** Right-hand label: cwd for workspaces, empty otherwise. */
	right: string;
	/** Status or harness this group is keyed on, for colouring the header. */
	status?: AgentStatus;
	agent?: string;
	agents: AgentSummary[];
	/** What each agent in `agents` started, flattened in tree order, for the rows under it. */
	kids?: Record<string, { agent: AgentSummary; depth: number; last: boolean }[]>;
}

/**
 * Collapse a home directory to `~`.
 *
 * The pane's cwd arrives absolute and the client has no `$HOME`. Both
 * platforms bordr targets put home under a two-segment root, so match that
 * shape rather than guessing at a common prefix across panes — a single agent
 * running outside home would otherwise poison the guess for every row.
 */
export function collapseHome(cwd: string): string {
	return cwd.replace(/^\/(?:home|Users)\/[^/]+/, '~');
}

/**
 * A pane's terminal title is still the shell's.
 *
 * A harness renames the terminal when it starts, so a title is normally the
 * work — "ctxc #11403". Some never do, or have not yet: an idle agy sits under
 * `tony@tm-work:~` and reads as a stray terminal in a list of agents. The
 * shapes below are what a shell writes and no harness would: `user@host:path`,
 * a bare path, and the empty title of a pane that has written nothing.
 */
const SHELL_TITLE = /^(?:[\w.-]+@[\w.-]+(?::.*)?|~(?:\/.*)?|\/.*)$/;

/**
 * What to call an agent whose terminal still carries the shell's title —
 * its workspace, which is at least the work it belongs to.
 */
export function agentTitle(
	title: string,
	workspaceLabel: string,
	paneId: string,
	agent = ''
): string {
	const named = title.trim();
	if (named && !SHELL_TITLE.test(named)) return named;
	// A workspace can be shell-shaped too: an agent started in home sits in a
	// workspace called `~`, so falling back to it just repeats the problem.
	const workspace = workspaceLabel.trim();
	if (workspace && !SHELL_TITLE.test(workspace)) return workspace;
	// The harness at least says what the row IS. The pane id, not the shell
	// title, when even that is missing: `~` identifies nothing.
	return agent.trim() || paneId;
}

const byTitle = (a: AgentSummary, b: AgentSummary) =>
	(a.title || a.paneId).localeCompare(b.title || b.paneId, 'en');

export function sortAgents(
	agents: AgentSummary[],
	sort: SortBy,
	look: Look = 'bordr'
): AgentSummary[] {
	const list = [...agents];
	if (sort === 'title') return list.sort(byTitle);
	// Highest seq first: the pane that changed most recently is the one you
	// are most likely to want.
	if (sort === 'recent') return list.sort((a, b) => b.seq - a.seq || byTitle(a, b));
	const order = statusOrder(look);
	return list.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || byTitle(a, b));
}

/**
 * Split the list into the pinned "needs you" set and the groups below it.
 *
 * Blocked panes are removed from the groups they would otherwise fall into, so
 * an agent waiting on you appears exactly once however the list is grouped.
 *
 * Blocked panes are also exempt from the badge and machine filters. Both are
 * persisted, so one left on from yesterday would otherwise hide an agent
 * that is waiting on you right now — and the service worker's summary
 * notification opens `/` precisely because blocked agents are pinned to the
 * top of it. A filter narrows the groups; it never hides a question.
 */
export function partitionAgents(
	agents: AgentSummary[],
	groupBy: GroupBy,
	sort: SortBy,
	filter: ListFilter | null = null,
	look: Look = 'bordr',
	machine: string | null = null
): { blocked: AgentSummary[]; groups: AgentGroup[] } {
	// Narrowed here rather than at the caller, so every reader of the list —
	// the page, and the conversation's swipe order — sees the same rows.
	const scoped = inMachineScope(agents, machine);
	const blocked = sortAgents(
		scoped.filter((a) => a.status === 'blocked'),
		sort,
		look
	);
	const rest = scoped.filter(
		(a) => a.status !== 'blocked' && (filter === null || matchesFilter(a, filter))
	);

	// What an agent started hangs under it, wherever its own status would put it,
	// and the family sits in the group of its most urgent member (Herdr's rule).
	// Agents with no parent link come out one to a family, so nothing moves.
	const families = nestAgents(rest).map((f) => ({
		...f,
		urgent: f.members.reduce(
			(best, m) =>
				compareAgentPriority(
					{ status: familyStatus(m.pane), seq: m.pane.seq },
					{ status: familyStatus(best), seq: best.seq }
				) < 0
					? m.pane
					: best,
			f.root
		)
	}));
	const familyOf = new Map(families.map((f) => [f.root.paneId, f]));
	const roots = families.map((f) => f.root);
	const kidsOf = (list: AgentSummary[]): AgentGroup['kids'] => {
		const out: NonNullable<AgentGroup['kids']> = {};
		for (const root of list) {
			const below = familyOf.get(root.paneId)?.members.slice(1) ?? [];
			if (below.length)
				out[root.paneId] = below.map((m) => ({ agent: m.pane, depth: m.depth, last: m.last }));
		}
		return Object.keys(out).length ? out : undefined;
	};

	if (groupBy === 'none') {
		const list = sortAgents(roots, sort, look);
		return {
			blocked,
			groups: roots.length
				? [{ key: 'all', left: '', right: '', agents: list, kids: kidsOf(list) }]
				: []
		};
	}

	if (groupBy === 'status') {
		// Blocked is left out: those are pinned above every group.
		const grouped = statusOrder(look).filter((s) => s !== 'blocked');
		const groups = grouped
			.map((status) => {
				const list = sortAgents(
					roots.filter((a) => familyStatus(familyOf.get(a.paneId)!.urgent) === status),
					sort,
					look
				);
				return {
					key: status,
					left: `${sectionLabel(status, look)} · ${list.length}`,
					right: '',
					status,
					agents: list,
					kids: kidsOf(list)
				};
			})
			.filter((g) => g.agents.length > 0);
		return { blocked, groups };
	}

	if (groupBy === 'machine') {
		const groups = machinesIn(roots)
			.map((machine) => {
				const list = sortAgents(
					roots.filter((a) => machineOf(a) === machine),
					sort,
					look
				);
				return {
					key: `machine:${machine}`,
					left: `${machineName(machine)} · ${list.length}`,
					right: '',
					agents: list,
					kids: kidsOf(list)
				};
			})
			.filter((g) => g.agents.length > 0);
		return { blocked, groups };
	}

	if (groupBy === 'harness') {
		const names = [...new Set(roots.map((a) => a.agent))].sort((a, b) => a.localeCompare(b, 'en'));
		const groups = names.map((agent) => {
			const list = sortAgents(
				roots.filter((a) => a.agent === agent),
				sort,
				look
			);
			return {
				key: agent,
				left: `${agent} · ${list.length}`,
				right: '',
				agent,
				agents: list,
				kids: kidsOf(list)
			};
		});
		return { blocked, groups };
	}

	// Workspace: first-seen order from the store, which is herdr's own order.
	const seen: string[] = [];
	const byWorkspace: Record<string, AgentSummary[]> = {};
	const labels: Record<string, AgentSummary> = {};
	for (const agent of roots) {
		const key = agent.workspaceId || 'other';
		if (!byWorkspace[key]) {
			byWorkspace[key] = [];
			labels[key] = agent;
			seen.push(key);
		}
		byWorkspace[key].push(agent);
	}
	return {
		blocked,
		groups: seen.map((key) => ({
			key,
			left: labels[key].workspaceLabel || labels[key].title || key,
			right: collapseHome(labels[key].cwd),
			agents: sortAgents(byWorkspace[key], sort, look),
			kids: kidsOf(byWorkspace[key])
		}))
	};
}

/**
 * What the badges at the top of the list can narrow it to.
 *
 * A status, or `dirty` — every pane whose repository has commits its upstream
 * does not, which is the question the badges could not answer before: not
 * "what is running" but "what have I left unpushed".
 */
export type ListFilter = AgentStatus | 'dirty';

/** Does this agent's directory have work its upstream has not got? */
export function isDirty(agent: AgentSummary): boolean {
	return (agent.ahead ?? 0) > 0;
}

export function matchesFilter(agent: AgentSummary, filter: ListFilter): boolean {
	return filter === 'dirty' ? isDirty(agent) : agent.status === filter;
}

/** The machine an agent runs on, by its label; empty for this computer. */
export function machineOf(agent: AgentSummary): string {
	return agent.machine ?? '';
}

/** A machine as the list names it. */
export function machineName(machine: string): string {
	return machine || 'This computer';
}

/**
 * The machines with agents in a list: this computer first, the rest by name.
 *
 * By name, not in the order agents arrive: the server sorts agents by status,
 * so arrival order reshuffled the machines every time an agent started or
 * finished, and a row of buttons must hold still under your thumb.
 */
export function machinesIn(agents: AgentSummary[]): string[] {
	return [...new Set(agents.map(machineOf))].sort(
		(a, b) => Number(a !== '') - Number(b !== '') || a.localeCompare(b, 'en')
	);
}

/** Each machine in the list with how many agents it runs, for the machine buttons. */
export function machineCounts(agents: AgentSummary[]): Array<{ machine: string; n: number }> {
	return machinesIn(agents).map((machine) => ({
		machine,
		n: agents.filter((a) => machineOf(a) === machine).length
	}));
}

/**
 * The machine the list is narrowed to, or null for every machine.
 *
 * A chosen machine with no agents in the list counts as no filter. That is
 * worked out here rather than by clearing the setting: another machine's
 * agents arrive a refresh after this one's, and a machine that drops off for
 * a minute comes back. Clearing would lose the choice; applying it anyway
 * would leave a list that is empty for a reason nothing on screen explains.
 */
export function activeMachine(agents: AgentSummary[], chosen: string | null): string | null {
	if (chosen === null) return null;
	return agents.some((a) => machineOf(a) === chosen) ? chosen : null;
}

/**
 * What the machine filter leaves in view: the chosen machine's agents, and
 * every blocked agent wherever it runs, because a filter never hides a question.
 */
export function inMachineScope(agents: AgentSummary[], chosen: string | null): AgentSummary[] {
	const only = activeMachine(agents, chosen);
	if (only === null) return agents;
	return agents.filter((a) => a.status === 'blocked' || machineOf(a) === only);
}

/**
 * Rollup cells, each also a filter.
 *
 * `unknown` is deliberately absent — it is a state bordr could not read, not
 * one you would go looking for. `dirty` is last because it is the only cell
 * that is not a status, and it counts PANES rather than commits: the cell is
 * a filter, and what it filters to is a set of rows.
 */
export function rollupCounts(
	agents: AgentSummary[]
): Array<{ status: ListFilter; n: number; label: string }> {
	const cells: Array<{ status: ListFilter; label: string }> = [
		{ status: 'blocked', label: 'blocked' },
		{ status: 'working', label: 'working' },
		{ status: 'done', label: 'done' },
		{ status: 'idle', label: 'idle' },
		{ status: 'dirty', label: 'unpushed' }
	];
	return cells.map((cell) => ({
		...cell,
		n: agents.filter((a) => matchesFilter(a, cell.status)).length
	}));
}

type ListPicker = AgentSummary['picker'];

/** What the list remembers about a question it answered, until the screen catches up. */
export interface AnsweredMark {
	scope: string;
	key: string;
	at: number;
	/** What was chosen, so the row can say which button was hit. */
	label: string;
}

/** A picker's identity: its question and options, so the NEXT question is never mistaken for it. */
export function pickerKey(picker: ListPicker): string {
	if (!picker?.options?.length) return '';
	return pickerIdentity(picker);
}

/**
 * Does an accepted answer retire this picker's buttons?
 *
 * Single-select only. On a checkbox picker the server's "accepted" means one
 * box flipped and the question is still open, waiting for more ticks and a
 * submit. Replacing its buttons with "sent" after the first toggle left no
 * way to tick a second option. A toggle also leaves the key unchanged —
 * `checked` is not part of it — so the key alone cannot tell the two apart.
 */
export function holdsAnswer(picker: ListPicker): boolean {
	return Boolean(picker?.options?.length) && picker?.multi !== true;
}

/** Has this exact question already been answered from the list, and not yet cleared? */
export function answerSettled(
	mark: AnsweredMark | undefined,
	picker: ListPicker,
	now: number,
	holdMs: number,
	scope = ''
): boolean {
	if (!mark || mark.scope !== scope || !holdsAnswer(picker)) return false;
	if (now - mark.at >= holdMs) return false;
	return mark.key === pickerKey(picker);
}

/**
 * The order the conversation view swipes through — the same order the list
 * renders, flattened, so "next" on a pane means the next one you can see.
 */
export function flatOrder(
	agents: AgentSummary[],
	groupBy: GroupBy,
	sort: SortBy,
	filter: ListFilter | null = null,
	look: Look = 'bordr',
	machine: string | null = null
): string[] {
	const { blocked, groups } = partitionAgents(agents, groupBy, sort, filter, look, machine);
	const below = (g: (typeof groups)[number], a: AgentSummary) =>
		g.kids?.[a.paneId]?.map((k) => k.agent) ?? [];
	return [...blocked, ...groups.flatMap((g) => g.agents.flatMap((a) => [a, ...below(g, a)]))].map(
		(a) => a.paneId
	);
}

export type WorkspaceRow =
	| { kind: 'workspace'; workspace: WorkspaceNode; nested: boolean }
	| { kind: 'repo'; key: string; name: string };

/**
 * The machine's workspaces with each linked worktree tucked under its repo,
 * the way herdr's sidebar files them.
 *
 * A worktree goes under the first workspace on the repo's main checkout. When
 * no workspace is open on the main checkout, the worktrees still sit together,
 * under a heading for the repo, at the place the first of them was. Otherwise
 * herdr's order stands.
 */
export function nestWorktrees(workspaces: WorkspaceNode[]): WorkspaceRow[] {
	const linked = (key: string) =>
		workspaces.filter((w) => w.worktree?.linked && w.worktree.repoKey === key);
	const placed = new Set<string>();
	const rows: WorkspaceRow[] = [];

	for (const workspace of workspaces) {
		if (placed.has(workspace.workspaceId)) continue;
		const wt = workspace.worktree;
		if (!wt || placed.has(`repo:${wt.repoKey}`)) {
			rows.push({ kind: 'workspace', workspace, nested: false });
			continue;
		}
		// Defer a linked checkout until its main workspace, even when listed later.
		if (
			wt.linked &&
			workspaces.some((w) => w.worktree?.repoKey === wt.repoKey && !w.worktree.linked)
		)
			continue;
		placed.add(`repo:${wt.repoKey}`);
		if (wt.linked) rows.push({ kind: 'repo', key: wt.repoKey, name: wt.repoName });
		else rows.push({ kind: 'workspace', workspace, nested: false });
		for (const child of linked(wt.repoKey)) {
			placed.add(child.workspaceId);
			rows.push({ kind: 'workspace', workspace: child, nested: true });
		}
	}
	return rows;
}

/** What `nestAgents` needs to know about a pane. */
export interface FamilyPane {
	paneId: string;
	/** Absent means yes: the agent list holds nothing else. */
	hasAgent?: boolean;
	parentPaneId?: string;
}

export interface AgentFamily<T extends FamilyPane> {
	/** The agent the family hangs from. */
	root: T;
	/** The root and everything under it, in tree order, with how far in each sits. */
	members: { pane: T; depth: number; last: boolean; kids: number }[];
	/** The most urgent member by the caller's order, which is where the family sorts. */
	urgent: T;
}

/** Deep enough for any real chain; stops a looped parent link (a reused pid) running away. */
const MAX_DEPTH = 6;

/**
 * Agents with whatever they started nested underneath, the way Herdr's agents
 * list draws them.
 *
 * A pane is shown if it is an agent, or if it hangs off something shown, so a
 * `>_ news-refresh` shell under its agent appears and a loose shell does not.
 * Panes with no `parentPaneId` (every pane on the TUI backend) come out as
 * one-member families in the order given, which is the flat list as before.
 *
 * With `urgency` set, families sort by their most urgent member and the
 * members keep their place under the root. Without it the order is untouched.
 */
export function nestAgents<T extends FamilyPane>(
	panes: T[],
	urgency?: (a: T, b: T) => number
): AgentFamily<T>[] {
	const byId = new Map(panes.map((p) => [p.paneId, p]));
	const shown = new Map<string, boolean>();
	const isShown = (p: T, depth = 0): boolean => {
		const known = shown.get(p.paneId);
		if (known !== undefined) return known;
		const parent = p.parentPaneId ? byId.get(p.parentPaneId) : undefined;
		const result =
			p.hasAgent !== false || (!!parent && depth < MAX_DEPTH && isShown(parent, depth + 1));
		shown.set(p.paneId, result);
		return result;
	};
	const visible = panes.filter((p) => isShown(p));
	const ids = new Set(visible.map((p) => p.paneId));
	const kidsOf = new Map<string, T[]>();
	const roots: T[] = [];
	for (const p of visible) {
		const parent = p.parentPaneId;
		if (parent && parent !== p.paneId && ids.has(parent)) {
			const list = kidsOf.get(parent);
			if (list) list.push(p);
			else kidsOf.set(parent, [p]);
		} else roots.push(p);
	}

	const placed = new Set<string>();
	const walk = (p: T, depth: number, last: boolean, out: AgentFamily<T>['members']) => {
		if (placed.has(p.paneId)) return;
		placed.add(p.paneId);
		const kids = (kidsOf.get(p.paneId) ?? []).filter((k) => !placed.has(k.paneId));
		out.push({ pane: p, depth, last, kids: kids.length });
		if (depth < MAX_DEPTH) kids.forEach((k, i) => walk(k, depth + 1, i === kids.length - 1, out));
	};

	const families: AgentFamily<T>[] = [];
	for (const root of roots) {
		const members: AgentFamily<T>['members'] = [];
		walk(root, 0, true, members);
		const urgent = urgency
			? members.reduce((best, m) => (urgency(m.pane, best) < 0 ? m.pane : best), root)
			: root;
		families.push({ root, members, urgent });
	}
	// A parent link that loops has no root; anything it left out is shown flat, not lost.
	for (const p of visible) {
		if (placed.has(p.paneId)) continue;
		const members: AgentFamily<T>['members'] = [];
		walk(p, 0, true, members);
		families.push({ root: p, members, urgent: p });
	}
	return urgency ? families.sort((a, b) => urgency(a.urgent, b.urgent)) : families;
}

/** A steady colour for a space's avatar, from its name, so it never changes between visits. */
export function spaceHue(name: string): number {
	let h = 0;
	for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) % 360;
	return h;
}

/** The letter in a space's avatar: its first letter or digit, else a dot. */
export function spaceInitial(name: string): string {
	return [...name].find((c) => /[\p{L}\p{N}]/u.test(c))?.toUpperCase() ?? '·';
}

/**
 * A family cut down to the members you want, with the tree marks redone: who is
 * last under its parent and how many each one still has below it. The root is
 * always kept. What sat under a dropped member moves up to the nearest kept
 * one, so an agent under a hidden shell hangs off the shell's parent rather
 * than sitting two levels in under a row with nothing to fold.
 */
export function trimFamily<T extends FamilyPane>(
	members: AgentFamily<T>['members'],
	keep: (member: AgentFamily<T>['members'][number]) => boolean
): AgentFamily<T>['members'] {
	const ancestors: { depth: number; kept: boolean }[] = [];
	const kept: AgentFamily<T>['members'] = [];
	members.forEach((m, i) => {
		while (ancestors.length && ancestors.at(-1)!.depth >= m.depth) ancestors.pop();
		const keepIt = i === 0 || keep(m);
		if (keepIt) kept.push({ ...m, depth: ancestors.filter((a) => a.kept).length });
		ancestors.push({ depth: m.depth, kept: keepIt });
	});
	return kept.map((m, i) => {
		let kids = 0;
		let last = true;
		for (let j = i + 1; j < kept.length && kept[j].depth > m.depth; j++)
			if (kept[j].depth === m.depth + 1) kids++;
		for (let j = i + 1; j < kept.length; j++) {
			if (kept[j].depth < m.depth) break;
			if (kept[j].depth === m.depth) {
				last = false;
				break;
			}
		}
		return { ...m, kids, last };
	});
}

/** What the side list needs to rank one agent: its family status, change counter and when it changed. */
export interface SidebarRank {
	status: string;
	seq: number;
	since?: number;
}

/**
 * The side list's agent families, as the layout settings ask for them.
 *
 * Herdr's layout (`herdrLayout`) nests sub-agents and shells under the agent
 * that started them and breaks a tie in status by how recently it changed.
 * Off, every agent is its own row and the tie falls to the change counter
 * alone, which is the order the list had before the layout came in. Hiding
 * started agents is a filter rather than layout, so it holds either way: it
 * needs the parent links to know what to hide, so only "mixed in" drops them.
 */
export function sidebarFamilies<T extends FamilyPane>(
	panes: T[],
	opts: { herdrLayout: boolean; order: AgentOrder; treeKids: TreeKids; showShells: boolean },
	rank: (pane: T) => SidebarRank
): AgentFamily<T>[] {
	const kids = !opts.herdrLayout && opts.treeKids === 'nested' ? 'flat' : opts.treeKids;
	const rows = kids === 'flat' ? panes.map((p) => ({ ...p, parentPaneId: undefined })) : panes;
	const ranked = (p: T) => {
		const r = rank(p);
		return opts.herdrLayout ? r : { status: r.status, seq: r.seq };
	};
	const made =
		opts.order === 'grouped'
			? nestAgents(rows)
			: nestAgents(rows, (a, b) => compareAgentPriority(ranked(a), ranked(b)));
	// What each family shows below its root. The root's urgency still decides
	// where it sorts, so a parent with hidden helpers still rises for them.
	return made.map((f) => ({
		...f,
		members: trimFamily(
			f.members,
			(m) => kids !== 'hidden' && (opts.showShells || m.pane.hasAgent !== false)
		)
	}));
}

/** The members still on show: none under a folded member, at any depth. */
export function unfolded<T extends FamilyPane>(
	members: AgentFamily<T>['members'],
	folded: { has(paneId: string): boolean }
): AgentFamily<T>['members'] {
	const ancestors: { depth: number; folded: boolean }[] = [];
	return members.filter((m) => {
		while (ancestors.length && ancestors.at(-1)!.depth >= m.depth) ancestors.pop();
		const show = !ancestors.some((a) => a.folded);
		ancestors.push({ depth: m.depth, folded: folded.has(m.pane.paneId) });
		return show;
	});
}

/** Rows a partition shows: an agent nested under its parent is shown, not hidden. */
export function shownCount(split: { blocked: unknown[]; groups: AgentGroup[] }): number {
	return split.groups.reduce(
		(n, g) => n + g.agents.length + Object.values(g.kids ?? {}).reduce((k, l) => k + l.length, 0),
		split.blocked.length
	);
}
