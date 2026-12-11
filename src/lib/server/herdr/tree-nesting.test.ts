import { expect, it, vi } from 'vitest';
import type { BranchInfo } from './branches';

const fixture = vi.hoisted(() => ({
	workspaces: [] as Record<string, unknown>[],
	panes: [] as Record<string, unknown>[],
	repo: undefined as BranchInfo['repo']
}));
vi.mock('./machines', () => ({ listMachines: () => [], refreshCoreMachines: async () => {} }));
vi.mock('./index', () => ({
	getClient: () => ({
		request: async (method: string) =>
			method === 'workspace.list'
				? { workspaces: fixture.workspaces }
				: method === 'pane.list'
					? { panes: fixture.panes }
					: { tabs: [{ tab_id: 't', workspace_id: 'w', label: 'x', number: 1 }] }
	})
}));
vi.mock('./layout', () => ({ layoutsFor: async () => new Map() }));
vi.mock('./branches', async (original) => ({
	...(await original<typeof import('./branches')>()),
	branchesFor: async (_m: unknown, cwds: string[]) =>
		new Map(
			cwds.map((cwd) => [cwd, { branch: 'main', ahead: 0, behind: 0, url: '', repo: fixture.repo }])
		)
}));
vi.mock('./connections', async (original) => ({
	...(await original<typeof import('./connections')>()),
	activeConnections: async () => []
}));
import { paneTree } from './tree';
import { parseRepo } from './branches';

const pane = (id: string, extra: Record<string, unknown> = {}) => ({
	pane_id: id,
	tab_id: 't',
	workspace_id: 'w',
	agent: 'claude',
	agent_status: 'idle',
	cwd: '/r',
	...extra
});

it('a TUI-shaped pane list (no parent, no name) comes out flat, with no extra fields', async () => {
	fixture.workspaces = [{ workspace_id: 'w', label: 'one' }];
	fixture.panes = [pane('p1'), pane('p2')];
	fixture.repo = undefined;
	const [w] = await paneTree();
	expect(w.worktree).toBeUndefined();
	for (const p of w.tabs[0].panes) {
		expect(p).not.toHaveProperty('parentPaneId');
		expect(p).not.toHaveProperty('name');
	}
});

it('carries a core parent link and name, and ignores a pane that is its own parent', async () => {
	fixture.workspaces = [{ workspace_id: 'w', label: 'one' }];
	fixture.panes = [
		pane('p1'),
		pane('p2', { parent_pane_id: 'p1', name: 'wt-fix' }),
		pane('p3', { parent_pane_id: 'p3' })
	];
	const [w] = await paneTree();
	const [, p2, p3] = w.tabs[0].panes;
	expect(p2).toMatchObject({ parentPaneId: 'p1', name: 'wt-fix' });
	expect(p3).not.toHaveProperty('parentPaneId');
});

it("fills the worktree from git when herdr did not say, and herdr's own word wins when it did", async () => {
	fixture.repo = { key: '/g/.git', name: 'g', linked: true };
	fixture.panes = [pane('p1')];
	fixture.workspaces = [{ workspace_id: 'w', label: 'one' }];
	expect((await paneTree())[0].worktree).toEqual({
		repoKey: '/g/.git',
		repoName: 'g',
		linked: true
	});

	fixture.workspaces = [
		{
			workspace_id: 'w',
			label: 'one',
			worktree: { repo_key: 'herdr-key', repo_name: 'h', is_linked_worktree: false }
		}
	];
	expect((await paneTree())[0].worktree).toEqual({
		repoKey: 'herdr-key',
		repoName: 'h',
		linked: false
	});
});

it('reads a clone and a linked worktree from git rev-parse output', () => {
	expect(parseRepo('/home/t/repo/.git\n/home/t/repo/.git')).toEqual({
		key: '/home/t/repo/.git',
		name: 'repo',
		linked: false
	});
	expect(parseRepo('/home/t/repo/.git\n/home/t/repo/.git/worktrees/x')).toEqual({
		key: '/home/t/repo/.git',
		name: 'repo',
		linked: true
	});
	// A submodule's git dir lives in the parent's .git, but it is no worktree.
	expect(parseRepo('/home/t/super/.git/modules/lib\n/home/t/super/.git/modules/lib')).toEqual({
		key: '/home/t/super/.git/modules/lib',
		name: 'lib',
		linked: false
	});
	expect(parseRepo('')).toBeUndefined();
});

it('names a space called after its folder (`D:`, `~`) by its first named tab', async () => {
	fixture.panes = [pane('p1')];
	for (const [label, shown] of [
		['D:', 'x'],
		['~', 'x'],
		['bordr', 'bordr'],
		['2', '2']
	]) {
		fixture.workspaces = [{ workspace_id: 'w', label }];
		expect((await paneTree())[0].label).toBe(shown);
	}
});

it('names a bare clone after its folder, whether kept in `.bare` or named `repo.git`', () => {
	// The bare repo in `<repo>/.bare` with every checkout a worktree beside it.
	expect(parseRepo('/home/t/repo/.bare\n/home/t/repo/.bare/worktrees/main')).toEqual({
		key: '/home/t/repo/.bare',
		name: 'repo',
		linked: true
	});
	expect(parseRepo('/srv/repo.git\n/srv/repo.git/worktrees/x')).toEqual({
		key: '/srv/repo.git',
		name: 'repo',
		linked: true
	});
	// Any other dot folder is the repo's own name, not a reason to name the parent.
	expect(parseRepo('/home/t/.dotfiles\n/home/t/.dotfiles')).toEqual({
		key: '/home/t/.dotfiles',
		name: '.dotfiles',
		linked: false
	});
});
