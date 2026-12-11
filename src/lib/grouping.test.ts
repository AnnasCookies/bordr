import { describe, expect, it } from 'vitest';
import {
	activeMachine,
	agentTitle,
	answerSettled,
	collapseHome,
	compareAgentPriority,
	flatOrder,
	holdsAnswer,
	inMachineScope,
	isDirty,
	machineCounts,
	machinesIn,
	nestWorktrees,
	nestAgents,
	shownCount,
	trimFamily,
	unfolded,
	familyStatus,
	sectionLabel,
	spaceHue,
	spaceInitial,
	partitionAgents,
	pickerKey,
	rollupCounts,
	sidebarFamilies,
	sortAgents
} from './grouping';
import type { AgentStatus, AgentSummary, WorkspaceNode } from './types';

function agent(over: Partial<AgentSummary> & { paneId: string }): AgentSummary {
	return {
		agent: 'claude',
		title: over.paneId,
		status: 'idle' as AgentStatus,
		cwd: '/home/dev/dev',
		seq: 1,
		workspaceId: 'w1',
		tabId: 't1',
		tabLabel: '',
		workspaceLabel: 'one',
		...over
	};
}

const FLEET: AgentSummary[] = [
	agent({ paneId: 'w1:p1', title: 'beta', status: 'working', workspaceId: 'w1', seq: 5 }),
	agent({ paneId: 'w1:p2', title: 'alpha', status: 'blocked', workspaceId: 'w1', seq: 9 }),
	agent({
		paneId: 'w2:p1',
		title: 'gamma',
		status: 'idle',
		agent: 'pi',
		workspaceId: 'w2',
		workspaceLabel: 'two',
		seq: 2
	}),
	agent({
		paneId: 'w2:p2',
		title: 'delta',
		status: 'done',
		agent: 'pi',
		workspaceId: 'w2',
		workspaceLabel: 'two',
		seq: 7
	})
];

describe('collapseHome', () => {
	it('collapses a home directory on either platform', () => {
		expect(collapseHome('/home/dev/Documents/Dev')).toBe('~/Documents/Dev');
		expect(collapseHome('/Users/dev/Documents')).toBe('~/Documents');
	});

	it('leaves a path outside home alone rather than mangling it', () => {
		expect(collapseHome('/srv/app')).toBe('/srv/app');
		expect(collapseHome('/home')).toBe('/home');
	});
});

describe('compareAgentPriority', () => {
	it('matches Herdr’s attention queue and breaks status ties by newest change', () => {
		const rows = [
			{ id: 'idle', status: 'idle', seq: 100 },
			{ id: 'working-old', status: 'working', seq: 2 },
			{ id: 'done', status: 'done', seq: 1 },
			{ id: 'blocked', status: 'blocked', seq: 0 },
			{ id: 'unknown', status: 'unknown', seq: 200 },
			{ id: 'working-new', status: 'working', seq: 9 }
		];

		expect(rows.sort(compareAgentPriority).map((row) => row.id)).toEqual([
			'blocked',
			'done',
			'working-new',
			'working-old',
			'idle',
			'unknown'
		]);
	});

	it('leaves exact ties in their existing grouped order', () => {
		const rows = [
			{ id: 'first', status: 'idle', seq: 4 },
			{ id: 'second', status: 'idle', seq: 4 }
		];
		expect(rows.sort(compareAgentPriority).map((row) => row.id)).toEqual(['first', 'second']);
	});
});

describe('sortAgents', () => {
	it('orders by status then title by default', () => {
		expect(sortAgents(FLEET, 'status-title').map((a) => a.title)).toEqual([
			'alpha',
			'beta',
			'delta',
			'gamma'
		]);
	});

	it('puts finished work before running work in the Herdr look', () => {
		expect(sortAgents(FLEET, 'status-title', 'herdr').map((a) => a.title)).toEqual([
			'alpha', // blocked
			'delta', // done
			'beta', // working
			'gamma' // idle
		]);
	});

	it('orders by title alone when asked', () => {
		expect(sortAgents(FLEET, 'title').map((a) => a.title)).toEqual([
			'alpha',
			'beta',
			'delta',
			'gamma'
		]);
	});

	it('puts the most recently changed pane first for recent', () => {
		expect(sortAgents(FLEET, 'recent').map((a) => a.seq)).toEqual([9, 7, 5, 2]);
	});

	it('never mutates the array it was given', () => {
		const before = FLEET.map((a) => a.paneId);
		sortAgents(FLEET, 'recent');
		expect(FLEET.map((a) => a.paneId)).toEqual(before);
	});
});

describe('partitionAgents', () => {
	/** The whole point of the needs-you section: it must not double-render. */
	it('pins blocked agents and removes them from every group', () => {
		for (const mode of ['workspace', 'machine', 'status', 'harness', 'none'] as const) {
			const { blocked, groups } = partitionAgents(FLEET, mode, 'status-title');
			expect(blocked.map((a) => a.paneId)).toEqual(['w1:p2']);
			const inGroups = groups.flatMap((g) => g.agents.map((a) => a.paneId));
			expect(inGroups).not.toContain('w1:p2');
			expect(new Set(inGroups).size).toBe(inGroups.length);
		}
	});

	it('groups by machine with this computer first, whatever order agents arrive in', () => {
		const { groups } = partitionAgents(
			[
				agent({ paneId: 'pc~w1:p1', machine: 'pc' }),
				agent({ paneId: 'w1:p1' }),
				agent({ paneId: 'pc~w2:p1', machine: 'pc' })
			],
			'machine',
			'status-title'
		);
		expect(groups.map((g) => g.left)).toEqual(['This computer · 1', 'pc · 2']);
	});

	it('groups by workspace in first-seen order, with the cwd on the right', () => {
		const { groups } = partitionAgents(FLEET, 'workspace', 'status-title');
		expect(groups.map((g) => g.left)).toEqual(['one', 'two']);
		expect(groups[0].right).toBe('~/dev');
	});

	it('groups by status in the documented order and omits empty statuses', () => {
		const { groups } = partitionAgents(FLEET, 'status', 'status-title');
		expect(groups.map((g) => g.left)).toEqual(['working · 1', 'done · 1', 'idle · 1']);
	});

	it("groups by status in Herdr's order and names in the Herdr look", () => {
		const { groups } = partitionAgents(FLEET, 'status', 'status-title', null, 'herdr');
		expect(groups.map((g) => g.left)).toEqual(['Done · 1', 'Working · 1', 'Idle · 1']);
		const titles = (ids: string[]) => ids.map((id) => FLEET.find((a) => a.paneId === id)?.title);
		expect(titles(flatOrder(FLEET, 'status', 'status-title', null, 'herdr'))).toEqual([
			'alpha',
			'delta',
			'beta',
			'gamma'
		]);
		expect(titles(flatOrder(FLEET, 'status', 'status-title'))).toEqual([
			'alpha',
			'beta',
			'delta',
			'gamma'
		]);
	});

	it('groups by harness alphabetically', () => {
		const { groups } = partitionAgents(FLEET, 'harness', 'status-title');
		expect(groups.map((g) => g.key)).toEqual(['claude', 'pi']);
	});

	it('returns one flat group with no header for none', () => {
		const { groups } = partitionAgents(FLEET, 'none', 'title');
		expect(groups).toHaveLength(1);
		expect(groups[0].left).toBe('');
		expect(groups[0].agents).toHaveLength(3);
	});

	it('produces no groups at all when only blocked agents exist', () => {
		const only = [FLEET[1]];
		expect(partitionAgents(only, 'none', 'title').groups).toEqual([]);
		expect(partitionAgents(only, 'workspace', 'title').groups).toEqual([]);
	});
});

describe('rollupCounts', () => {
	// `unknown` is a state bordr could not read, not one you go looking for,
	// so it gets no cell and is counted into none of the others.
	it('counts the cells the grid shows, never unknown', () => {
		const withUnknown = [...FLEET, agent({ paneId: 'w3:p1', status: 'unknown' })];
		expect(rollupCounts(withUnknown)).toEqual([
			{ status: 'blocked', label: 'blocked', n: 1 },
			{ status: 'working', label: 'working', n: 1 },
			{ status: 'done', label: 'done', n: 1 },
			{ status: 'idle', label: 'idle', n: 1 },
			{ status: 'dirty', label: 'unpushed', n: 0 }
		]);
	});
});

describe('flatOrder', () => {
	/** Swiping between agents must follow what the list actually shows. */
	it('matches the rendered order, blocked first', () => {
		expect(flatOrder(FLEET, 'workspace', 'status-title')).toEqual([
			'w1:p2',
			'w1:p1',
			'w2:p2',
			'w2:p1'
		]);
	});

	it('changes with the sort, so swipe follows what you see', () => {
		expect(flatOrder(FLEET, 'none', 'recent')).toEqual(['w1:p2', 'w2:p2', 'w1:p1', 'w2:p1']);
	});
});

describe('agentTitle', () => {
	it('keeps a title the harness wrote', () => {
		expect(agentTitle('ctxc #11403', 'bordr', 'w1:p1')).toBe('ctxc #11403');
	});

	/**
	 * The case this exists for: an idle agy under the shell's own title, which
	 * read as a stray terminal in a list of agents.
	 */
	it('falls back to the workspace when the shell title is still up', () => {
		expect(agentTitle('tony@tm-work:~', 'win-vm-omarchy', 'wJ:p1')).toBe('win-vm-omarchy');
		expect(agentTitle('~', 'bordr', 'w3:p1')).toBe('bordr');
		expect(agentTitle('~/code/platform', 'platform', 'w6:p1')).toBe('platform');
		expect(agentTitle('/var/log', 'logs', 'w2:p1')).toBe('logs');
		expect(agentTitle('', 'e2e', 'wM:p1')).toBe('e2e');
	});

	it('does not mistake real work for a shell prompt', () => {
		expect(agentTitle('Fix the @mentions parser', 'bordr', 'w1:p1')).toBe(
			'Fix the @mentions parser'
		);
		expect(agentTitle('user@host is unreachable', 'ops', 'w1:p1')).toBe('user@host is unreachable');
	});

	/**
	 * An agent started in home sits in a workspace called `~`, so falling back
	 * to the workspace just repeats the problem — say what the row is instead.
	 */
	it('names the harness when the workspace is shell-shaped too', () => {
		expect(agentTitle('~', '~', 'wB:p1', 'opencode')).toBe('opencode');
	});

	it('has the pane id to fall back on when there is nothing else', () => {
		expect(agentTitle('~', '', 'w9:p2')).toBe('w9:p2');
	});
});

describe('answered pickers on the list', () => {
	type ListPicker = NonNullable<AgentSummary['picker']>;
	const HOLD = 8_000;
	const single: ListPicker = {
		question: 'Which colour?',
		multi: false,
		options: [
			{ index: 1, label: 'Red', selected: true },
			{ index: 2, label: 'Blue', selected: false }
		]
	};
	const multi: ListPicker = {
		question: 'Which colours?',
		multi: true,
		options: [
			{ index: 1, label: 'Red', selected: true, checked: true },
			{ index: 2, label: 'Blue', selected: false, checked: false }
		]
	};
	const markFor = (picker: ListPicker) => ({
		scope: '',
		key: pickerKey(picker),
		at: 1_000,
		label: 'Red'
	});

	it('holds a single-select answer until the screen catches up, and no longer', () => {
		expect(holdsAnswer(single)).toBe(true);
		expect(answerSettled(markFor(single), single, 2_000, HOLD)).toBe(true);
		expect(answerSettled(markFor(single), single, 1_000 + HOLD, HOLD)).toBe(false);
	});

	/**
	 * The defect: one checkbox toggle replaced the options with `sent "Red"`,
	 * so a second option could never be ticked. A toggle leaves the key as it
	 * was, so nothing but the picker's kind can tell the two cases apart.
	 */
	it('does not hold an identical question on a replacement source', () => {
		const mark = { ...markFor(single), scope: 'source-a' };
		expect(answerSettled(mark, single, 2_000, HOLD, 'source-a')).toBe(true);
		expect(answerSettled(mark, single, 2_000, HOLD, 'source-b')).toBe(false);
	});

	it('never holds a multi-select picker after a checkbox toggle', () => {
		expect(holdsAnswer(multi)).toBe(false);
		const toggled: ListPicker = {
			...multi,
			options: multi.options.map((o) => (o.index === 2 ? { ...o, checked: true } : o))
		};
		expect(pickerKey(toggled)).toBe(pickerKey(multi));
		expect(answerSettled(markFor(multi), toggled, 2_000, HOLD)).toBe(false);
	});

	it('does not swallow the next question', () => {
		const next: ListPicker = { ...single, question: 'Which shade?' };
		expect(answerSettled(markFor(single), next, 2_000, HOLD)).toBe(false);
	});

	it('holds nothing once the picker has gone', () => {
		expect(holdsAnswer(null)).toBe(false);
		expect(answerSettled(markFor(single), null, 2_000, HOLD)).toBe(false);
	});
});

describe('list filters', () => {
	const REPOS: AgentSummary[] = [
		agent({ paneId: 'w1:p1', status: 'working', branch: 'main', ahead: 0, behind: 0 }),
		agent({ paneId: 'w1:p2', status: 'idle', branch: 'feat/x', ahead: 3, behind: 0 }),
		agent({ paneId: 'w2:p1', status: 'blocked', branch: 'main', ahead: 1, behind: 2 }),
		// Not a repository at all: no branch, and never dirty.
		agent({ paneId: 'w2:p2', status: 'idle' })
	];

	it('counts a cell per status, plus panes with unpushed commits', () => {
		expect(rollupCounts(REPOS)).toEqual([
			{ status: 'blocked', label: 'blocked', n: 1 },
			{ status: 'working', label: 'working', n: 1 },
			{ status: 'done', label: 'done', n: 0 },
			{ status: 'idle', label: 'idle', n: 2 },
			{ status: 'dirty', label: 'unpushed', n: 2 }
		]);
	});

	// Behind-only is not unpushed: there is nothing of yours to lose.
	it('does not call a branch that is only behind its upstream unpushed', () => {
		expect(isDirty(agent({ paneId: 'w3:p1', branch: 'main', ahead: 0, behind: 4 }))).toBe(false);
		expect(isDirty(agent({ paneId: 'w3:p2', branch: 'main', ahead: 1, behind: 4 }))).toBe(true);
	});

	it('narrows the groups to one status', () => {
		const { groups } = partitionAgents(REPOS, 'none', 'status-title', 'idle');
		expect(groups.flatMap((g) => g.agents).map((a) => a.paneId)).toEqual(['w1:p2', 'w2:p2']);
	});

	/**
	 * The filter is persisted, so one left lit from yesterday must not hide an
	 * agent that is waiting on you now. The summary notification opens `/` on
	 * the promise that blocked agents are pinned to the top of it.
	 */
	it('never hides a blocked agent, whatever filter is lit', () => {
		for (const filter of ['working', 'done', 'idle', 'unknown'] as const) {
			const { blocked, groups } = partitionAgents(REPOS, 'none', 'status-title', filter);
			expect(
				blocked.map((a) => a.paneId),
				filter
			).toEqual(['w2:p1']);
			expect(
				groups.flatMap((g) => g.agents).map((a) => a.paneId),
				filter
			).not.toContain('w2:p1');
		}
		// Swiping follows the list, so the blocked pane leads there too.
		expect(flatOrder(REPOS, 'none', 'status-title', 'working')).toEqual(['w2:p1', 'w1:p1']);
	});

	it('keeps a blocked pane pinned when it matches the filter', () => {
		const { blocked, groups } = partitionAgents(REPOS, 'none', 'status-title', 'dirty');
		expect(blocked.map((a) => a.paneId)).toEqual(['w2:p1']);
		expect(groups.flatMap((g) => g.agents).map((a) => a.paneId)).toEqual(['w1:p2']);
	});

	/**
	 * The conversation swipes through flatOrder. If it ignored the filter,
	 * "next" would step onto a row that is not on the list you came from.
	 */
	it('walks the filtered list, so swiping matches what is on screen', () => {
		expect(flatOrder(REPOS, 'none', 'status-title', 'dirty')).toEqual(['w2:p1', 'w1:p2']);
		expect(flatOrder(REPOS, 'none', 'status-title', null)).toHaveLength(4);
	});

	it('shows everything when no badge is lit', () => {
		expect(partitionAgents(REPOS, 'none', 'status-title', null).groups[0].agents).toHaveLength(3);
	});
});

it('does not hold a same-word approval for a different subject or write-in meaning', () => {
	const picker = {
		question: 'Proceed?',
		context: ['tool A'],
		multi: false,
		options: [{ index: 1, label: 'Yes', selected: true }]
	};
	const mark = { scope: '', key: pickerKey(picker), at: 1000, label: 'Yes' };
	expect(answerSettled(mark, { ...picker, context: ['tool B'] }, 2000, 8000)).toBe(false);
	expect(
		answerSettled(
			mark,
			{ ...picker, options: [{ index: 1, label: 'Yes', selected: true, writeIn: true }] },
			2000,
			8000
		)
	).toBe(false);
});

describe('nestWorktrees', () => {
	const ws = (id: string, repo?: string, linked = false): WorkspaceNode => ({
		workspaceId: id,
		machine: '',
		label: id,
		number: 0,
		focused: false,
		branch: '',
		ahead: 0,
		behind: 0,
		worktree: repo ? { repoKey: repo, repoName: repo, linked } : undefined,
		tabs: []
	});
	const shape = (rows: ReturnType<typeof nestWorktrees>) =>
		rows.map((r) =>
			r.kind === 'repo' ? `#${r.name}` : `${r.nested ? '  ' : ''}${r.workspace.workspaceId}`
		);

	it('puts worktrees under the main checkout, wherever herdr listed them', () => {
		const rows = nestWorktrees([
			ws('wt1', 'ccd', true),
			ws('plain'),
			ws('ccd', 'ccd'),
			ws('wt2', 'ccd', true)
		]);
		// Encountering a worktree first must not hide its actual main checkout.
		expect(shape(rows)).toEqual(['plain', 'ccd', '  wt1', '  wt2']);
	});

	it('nests under the main checkout when it comes first', () => {
		const rows = nestWorktrees([ws('ccd', 'ccd'), ws('x'), ws('wt', 'ccd', true)]);
		expect(shape(rows)).toEqual(['ccd', '  wt', 'x']);
	});

	it('uses a repository heading only when no main checkout workspace exists', () => {
		expect(shape(nestWorktrees([ws('wt1', 'r', true), ws('plain'), ws('wt2', 'r', true)]))).toEqual(
			['#r', '  wt1', '  wt2', 'plain']
		);
	});

	it('leaves a second workspace on the same checkout flat', () => {
		const rows = nestWorktrees([ws('a', 'r'), ws('b', 'r')]);
		expect(shape(rows)).toEqual(['a', 'b']);
	});
});

describe('nestAgents', () => {
	const pane = (paneId: string, hasAgent: boolean, parentPaneId?: string, status = 'idle') => ({
		paneId,
		hasAgent,
		parentPaneId,
		status
	});
	const shape = (families: ReturnType<typeof nestAgents<ReturnType<typeof pane>>>) =>
		families.map((f) => f.members.map((m) => `${'  '.repeat(m.depth)}${m.pane.paneId}`));
	const rank: Record<string, number> = { blocked: 0, done: 1, working: 2, idle: 3 };
	const urgency = (a: { status: string }, b: { status: string }) => rank[a.status] - rank[b.status];

	it('leaves panes with no parent link flat and in order, as the TUI backend sends them', () => {
		const families = nestAgents([pane('a', true), pane('b', true), pane('sh', false)]);
		expect(shape(families)).toEqual([['a'], ['b']]);
	});

	it('nests children under their agent, shells included, and drops a loose shell', () => {
		const families = nestAgents([
			pane('p', true),
			pane('k1', true, 'p'),
			pane('ci', false, 'p'),
			pane('loose', false)
		]);
		expect(shape(families)).toEqual([['p', '  k1', '  ci']]);
		expect(families[0].members.map((m) => [m.last, m.kids])).toEqual([
			[true, 2],
			[false, 0],
			[true, 0]
		]);
	});

	it('shows an agent whose parent is a loose shell, at the top', () => {
		expect(shape(nestAgents([pane('sh', false), pane('a', true, 'sh')]))).toEqual([['a']]);
	});

	it('sorts a family by its most urgent member and keeps the children underneath', () => {
		const families = nestAgents(
			[
				pane('idle1', true, undefined, 'idle'),
				pane('p', true, undefined, 'idle'),
				pane('kid', true, 'p', 'blocked'),
				pane('work', true, undefined, 'working')
			],
			urgency
		);
		expect(shape(families)).toEqual([['p', '  kid'], ['work'], ['idle1']]);
		expect(families[0].urgent.paneId).toBe('kid');
	});

	it('survives a parent link that loops, and a pane that is its own parent', () => {
		const families = nestAgents([pane('a', true, 'b'), pane('b', true, 'a'), pane('c', true, 'c')]);
		expect(families.flatMap((f) => f.members.map((m) => m.pane.paneId)).sort()).toEqual([
			'a',
			'b',
			'c'
		]);
	});
});

describe('space avatars', () => {
	it('gives the same colour every time and a letter from the name', () => {
		expect(spaceHue('ccd-platform')).toBe(spaceHue('ccd-platform'));
		expect(spaceHue('a')).toBeGreaterThanOrEqual(0);
		expect(spaceHue('a')).toBeLessThan(360);
		expect(spaceInitial('ccd-platform')).toBe('C');
		expect(spaceInitial('~')).toBe('·');
		expect(spaceInitial('_9lives')).toBe('9');
	});
});

describe("Herdr's order and names", () => {
	it('breaks a tie on rank by how recently the status changed, then by seq', () => {
		const rows = [
			{ id: 'old', status: 'working', seq: 9, since: 100 },
			{ id: 'new', status: 'working', seq: 1, since: 200 },
			{ id: 'unknown-since', status: 'working', seq: 5 }
		];
		expect(rows.sort(compareAgentPriority).map((r) => r.id)).toEqual([
			'new',
			'old',
			'unknown-since'
		]);
	});

	it('names the sections the way Herdr does in the Herdr look, and plainly otherwise', () => {
		const statuses = ['blocked', 'done', 'working', 'idle', 'unknown'];
		expect(statuses.map((s) => sectionLabel(s, 'herdr'))).toEqual([
			'Needs you',
			'Done',
			'Working',
			'Idle',
			'Other'
		]);
		expect(statuses.map((s) => sectionLabel(s))).toEqual([
			'needs you',
			'done',
			'working',
			'idle',
			'unknown'
		]);
	});

	it('never calls a sub-agent done', () => {
		expect(familyStatus({ status: 'done', parentPaneId: 'p' })).toBe('idle');
		expect(familyStatus({ status: 'done' })).toBe('done');
		expect(familyStatus({ status: 'working', parentPaneId: 'p' })).toBe('working');
	});
});

describe('partitionAgents with sub-agents', () => {
	const fleet = [
		agent({ paneId: 'p', title: 'parent', status: 'idle', seq: 1 }),
		agent({ paneId: 'k1', title: 'kid-working', status: 'working', seq: 2, parentPaneId: 'p' }),
		agent({ paneId: 'k2', title: 'kid-done', status: 'done', seq: 3, parentPaneId: 'p' }),
		agent({ paneId: 'solo', title: 'solo', status: 'idle', seq: 4 })
	];

	it('puts a family in the group of its most urgent member, kids underneath, listed once', () => {
		const { groups } = partitionAgents(fleet, 'status', 'status-title');
		expect(groups.map((g) => g.left)).toEqual(['working · 1', 'idle · 1']);
		expect(groups[0].agents.map((a) => a.paneId)).toEqual(['p']);
		expect(groups[0].kids?.p.map((k) => [k.agent.paneId, k.depth])).toEqual([
			['k1', 1],
			['k2', 1]
		]);
		const everywhere = groups.flatMap((g) => g.agents.map((a) => a.paneId));
		expect(everywhere).toEqual(['p', 'solo']);
	});

	it('swipes through the kids straight after their parent', () => {
		expect(flatOrder(fleet, 'status', 'status-title')).toEqual(['p', 'k1', 'k2', 'solo']);
	});

	it('leaves agents with no parent link exactly as before', () => {
		const { groups } = partitionAgents(FLEET, 'status', 'status-title');
		expect(groups.every((g) => g.kids === undefined)).toBe(true);
	});

	it('counts the kids under a parent as shown, so a filter does not call them hidden', () => {
		expect(shownCount(partitionAgents(fleet, 'status', 'status-title'))).toBe(fleet.length);
		const working = [
			agent({ paneId: 'p', status: 'working', seq: 1 }),
			agent({ paneId: 'k', status: 'working', seq: 2, parentPaneId: 'p' })
		];
		expect(shownCount(partitionAgents(working, 'status', 'status-title', 'working'))).toBe(2);
	});
});

describe('trimFamily', () => {
	const pane = (paneId: string, hasAgent: boolean, parentPaneId?: string) => ({
		paneId,
		hasAgent,
		parentPaneId
	});
	const family = nestAgents([
		pane('p', true),
		pane('a1', true, 'p'),
		pane('sh', false, 'p'),
		pane('a2', true, 'p')
	])[0].members;

	it('drops what you ask and redoes the marks, so the tree line still ends on the last row', () => {
		const trimmed = trimFamily(family, (m) => m.pane.hasAgent !== false);
		expect(trimmed.map((m) => m.pane.paneId)).toEqual(['p', 'a1', 'a2']);
		expect(trimmed.map((m) => m.last)).toEqual([true, false, true]);
		expect(trimmed[0].kids).toBe(2);
	});

	it('keeps the root even if told to drop everything, with no kids', () => {
		const trimmed = trimFamily(family, () => false);
		expect(trimmed.map((m) => m.pane.paneId)).toEqual(['p']);
		expect(trimmed[0].kids).toBe(0);
	});

	it('moves what sat under a dropped shell up to its parent, so the root can fold it', () => {
		const deep = nestAgents([pane('p', true), pane('sh', false, 'p'), pane('a', true, 'sh')])[0]
			.members;
		const trimmed = trimFamily(deep, (m) => m.pane.hasAgent !== false);
		expect(trimmed.map((m) => [m.pane.paneId, m.depth])).toEqual([
			['p', 0],
			['a', 1]
		]);
		expect(trimmed[0].kids).toBe(1);
	});
});

describe('unfolded', () => {
	const pane = (paneId: string, parentPaneId?: string) => ({
		paneId,
		hasAgent: true,
		parentPaneId
	});
	// root -> sub -> shell, and a second child of root
	const members = nestAgents([
		pane('root'),
		pane('sub', 'root'),
		pane('sh', 'sub'),
		pane('b', 'root')
	])[0].members;
	const ids = (folded: string[]) => unfolded(members, new Set(folded)).map((m) => m.pane.paneId);

	it('hides only what is under the member folded, at any depth', () => {
		expect(ids([])).toEqual(['root', 'sub', 'sh', 'b']);
		expect(ids(['sub'])).toEqual(['root', 'sub', 'b']);
		expect(ids(['root'])).toEqual(['root']);
		expect(ids(['root', 'sub'])).toEqual(['root']);
	});
});

describe('machine filter', () => {
	const fleet = [
		agent({ paneId: 'zed~w1:p1', title: 'zed-idle', machine: 'zed' }),
		agent({ paneId: 'w1:p1', title: 'local-working', status: 'working' }),
		agent({ paneId: 'pc~w1:p1', title: 'pc-done', status: 'done', machine: 'pc' }),
		agent({ paneId: 'pc~w2:p1', title: 'pc-blocked', status: 'blocked', machine: 'pc' }),
		agent({ paneId: 'zed~w2:p1', title: 'zed-blocked', status: 'blocked', machine: 'zed' })
	];
	const shown = (machine: string | null, filter: 'working' | 'done' | null = null) =>
		partitionAgents(fleet, 'none', 'title', filter, 'bordr', machine).groups.flatMap((g) =>
			g.agents.map((a) => a.paneId)
		);

	it('lists this computer first and the other machines by name, however agents arrive', () => {
		expect(machinesIn(fleet)).toEqual(['', 'pc', 'zed']);
		expect(machineCounts(fleet)).toEqual([
			{ machine: '', n: 1 },
			{ machine: 'pc', n: 2 },
			{ machine: 'zed', n: 2 }
		]);
		const { groups } = partitionAgents(fleet, 'machine', 'title');
		expect(groups.map((g) => g.left)).toEqual(['This computer · 1', 'pc · 1', 'zed · 1']);
	});

	it('narrows the groups to one machine, and empty means this computer, not every machine', () => {
		expect(shown('pc')).toEqual(['pc~w1:p1']);
		expect(shown('')).toEqual(['w1:p1']);
		expect(shown(null)).toEqual(['w1:p1', 'pc~w1:p1', 'zed~w1:p1']);
	});

	it('never hides a blocked agent, whichever machine it runs on', () => {
		const { blocked } = partitionAgents(fleet, 'none', 'title', null, 'bordr', '');
		expect(blocked.map((a) => a.paneId)).toEqual(['pc~w2:p1', 'zed~w2:p1']);
		expect(inMachineScope(fleet, '').map((a) => a.paneId)).toEqual([
			'w1:p1',
			'pc~w2:p1',
			'zed~w2:p1'
		]);
	});

	it('combines with the badge filter', () => {
		expect(shown('pc', 'done')).toEqual(['pc~w1:p1']);
		expect(shown('', 'done')).toEqual([]);
	});

	/**
	 * Kept rather than cleared, because another machine's agents arrive a
	 * refresh late and a machine can drop off and come back.
	 */
	it('treats a machine with no agents in the list as no filter', () => {
		expect(activeMachine(fleet, 'gone')).toBeNull();
		expect(activeMachine(fleet, 'pc')).toBe('pc');
		expect(shown('gone')).toEqual(shown(null));
		expect(activeMachine([agent({ paneId: 'pc~w1:p1', machine: 'pc' })], '')).toBeNull();
	});

	it('swipes through only the machine on screen, blocked agents first', () => {
		expect(flatOrder(fleet, 'none', 'title', null, 'bordr', 'zed')).toEqual([
			'pc~w2:p1',
			'zed~w2:p1',
			'zed~w1:p1'
		]);
	});

	it('counts a sub-agent under its parent as listed, not hidden', () => {
		const family = [
			agent({ paneId: 'p', status: 'working' }),
			agent({ paneId: 'k', status: 'working', parentPaneId: 'p' }),
			agent({ paneId: 'other', status: 'idle' })
		];
		const split = partitionAgents(family, 'none', 'title', 'working');
		expect(split.groups[0].agents.map((a) => a.paneId)).toEqual(['p']);
		expect(family.length - shownCount(split)).toBe(1);
	});
});

describe('sidebarFamilies', () => {
	const pane = (paneId: string, hasAgent: boolean, parentPaneId?: string) => ({
		paneId,
		hasAgent,
		parentPaneId
	});
	const shape = (families: ReturnType<typeof sidebarFamilies<ReturnType<typeof pane>>>) =>
		families.map((f) => f.members.map((m) => `${'  '.repeat(m.depth)}${m.pane.paneId}`));
	const panes = [
		pane('old', true),
		pane('new', true),
		pane('p', true),
		pane('kid', true, 'p'),
		pane('ci', false, 'p')
	];
	// `old` and `new` tie on status; `old` has the higher change counter, `new` changed last.
	const ranks: Record<string, { status: string; seq: number; since: number }> = {
		old: { status: 'working', seq: 9, since: 100 },
		new: { status: 'working', seq: 1, since: 200 },
		p: { status: 'idle', seq: 0, since: 0 },
		kid: { status: 'idle', seq: 0, since: 0 },
		ci: { status: 'idle', seq: 0, since: 0 }
	};
	const rank = (p: { paneId: string }) => ranks[p.paneId];
	const opts = {
		herdrLayout: true,
		order: 'priority' as const,
		treeKids: 'nested' as const,
		showShells: true
	};

	it("nests and sorts the latest change first with Herdr's layout", () => {
		expect(shape(sidebarFamilies(panes, opts, rank))).toEqual([
			['new'],
			['old'],
			['p', '  kid', '  ci']
		]);
	});

	it('without it, lists every agent on its own row in the order from before the layout', () => {
		expect(shape(sidebarFamilies(panes, { ...opts, herdrLayout: false }, rank))).toEqual([
			['old'],
			['new'],
			['p'],
			['kid']
		]);
	});

	it('still hides started agents without the layout when they are set to hidden', () => {
		const off = { ...opts, herdrLayout: false, treeKids: 'hidden' as const };
		expect(shape(sidebarFamilies(panes, off, rank))).toEqual([['old'], ['new'], ['p']]);
	});

	it('leaves grouped order in tree order either way', () => {
		const grouped = { ...opts, order: 'grouped' as const };
		expect(shape(sidebarFamilies(panes, grouped, rank))).toEqual([
			['old'],
			['new'],
			['p', '  kid', '  ci']
		]);
		expect(shape(sidebarFamilies(panes, { ...grouped, herdrLayout: false }, rank))).toEqual([
			['old'],
			['new'],
			['p'],
			['kid']
		]);
	});
});
