import { describe, expect, it } from 'vitest';
import { find, findable } from './find';
import type { AgentSummary, PaneNode, WorkspaceNode } from './types';

const pane = (over: Partial<PaneNode> & { paneId: string }): PaneNode => ({
	tabId: 't1',
	workspaceId: 'w1',
	agent: '',
	hasAgent: false,
	status: 'shell',
	title: '',
	cwd: '',
	focused: false,
	...over
});

const space = (over: Partial<WorkspaceNode>, panes: PaneNode[], tab = '1'): WorkspaceNode => ({
	workspaceId: 'w1',
	machine: '',
	label: 'bordr',
	number: 1,
	focused: false,
	branch: 'main',
	ahead: 0,
	behind: 0,
	tabs: [{ tabId: 't1', workspaceId: 'w1', label: tab, number: 1, focused: false, panes }],
	...over
});

const tree = [
	space({}, [
		pane({ paneId: 'w1:p1', agent: 'claude', hasAgent: true, status: 'idle', title: 'fix login' }),
		pane({ paneId: 'w1:p2', name: 'dev-server', cwd: '/home/dev/bordr' })
	]),
	space(
		{ workspaceId: 'w2', machine: 'box-two', label: 'notes', branch: 'feat/graph' },
		[pane({ paneId: 'box-two~w2:p1', agent: 'codex', hasAgent: true, title: 'sam@box-two:~' })],
		'◑ reviews'
	)
];
const live = [
	{ paneId: 'w1:p1', title: 'fix login', status: 'blocked', preview: 'Which OAuth scope?' }
] as AgentSummary[];
const rows = findable(tree, live);
const ids = (query: string) => find(rows, query).map((r) => `${r.kind}:${r.paneId}`);

describe('find', () => {
	it('finds nothing for an empty query', () => {
		expect(find(rows, '  ')).toEqual([]);
	});

	it('finds a space by name, branch or machine, and lands on its agent', () => {
		expect(ids('feat/graph')).toEqual(['space:box-two~w2:p1']);
		// The space row goes to the agent, not the shell beside it.
		expect(find(rows, 'bordr')[0]).toMatchObject({ kind: 'space', paneId: 'w1:p1' });
	});

	it('finds a terminal the tree may be hiding, by its name or folder', () => {
		expect(ids('dev-server')).toEqual(['terminal:w1:p2']);
		expect(ids('terminal')).toEqual(['terminal:w1:p2']);
	});

	it('finds an agent by harness, tab name, live status line and machine', () => {
		expect(ids('codex')).toEqual(['agent:box-two~w2:p1']);
		expect(ids('reviews')).toEqual(['agent:box-two~w2:p1']);
		expect(ids('oauth')).toEqual(['agent:w1:p1']);
		expect(ids('box-two')).toEqual(['space:box-two~w2:p1', 'agent:box-two~w2:p1']);
	});

	it('needs every word, in any field, whatever the case', () => {
		expect(ids('LOGIN claude')).toEqual(['agent:w1:p1']);
		expect(ids('login codex')).toEqual([]);
	});

	it('puts a match in the name ahead of a match elsewhere', () => {
		// `bordr` is the space's name and only the folder of the terminal.
		expect(ids('bordr').at(0)).toBe('space:w1:p1');
		expect(find(rows, 'login')[0].status).toBe('blocked');
	});

	it('names a shell-titled agent for its space, as the lists do', () => {
		expect(find(rows, 'codex')[0].title).toBe('notes');
	});

	it('gives a space the most pressing live state of its agents', () => {
		expect(rows.find((r) => r.kind === 'space' && r.title === 'bordr')?.status).toBe('blocked');
	});

	it("finds an agent by its own branch, not only its space's", () => {
		const own = findable(tree, [{ ...live[0], branch: 'fix-two' }] as AgentSummary[]);
		expect(find(own, 'fix-two').map((r) => r.paneId)).toEqual(['w1:p1']);
	});

	it('finds an agent by its live footer lines and its own folder', () => {
		const seen = findable(tree, [
			{ ...live[0], cwd: '/home/dev/worktree-nine', statusRows: ['opus-9 · 40% context'] }
		] as AgentSummary[]);
		expect(find(seen, 'opus-9').map((r) => r.paneId)).toEqual(['w1:p1']);
		expect(find(seen, 'worktree-nine').map((r) => r.paneId)).toEqual(['w1:p1']);
	});

	it("ranks a match in the pane's own name with a match in its title", () => {
		const named = findable(
			[
				space({}, [
					pane({ paneId: 'folder', name: 'logs', cwd: '/home/dev/review' }),
					pane({ paneId: 'own', agent: 'claude', hasAgent: true, name: 'review', title: 'build' })
				])
			],
			[]
		);
		expect(find(named, 'review', 1).map((r) => r.paneId)).toEqual(['own']);
	});

	it('does not call a space or a row done for a finished sub-agent', () => {
		const family = findable(
			[
				space({}, [
					pane({ paneId: 'boss', agent: 'claude', hasAgent: true, status: 'idle' }),
					pane({
						paneId: 'kid',
						agent: 'claude',
						hasAgent: true,
						status: 'done',
						parentPaneId: 'boss'
					})
				])
			],
			[]
		);
		expect(family.map((r) => r.status)).toEqual(['idle', 'idle', 'idle']);
	});
});
