import { getClient } from './index';
import { isDefaultSpaceName, tabName } from '#lib/tab-label.js';
import type { HerdrClient } from './client';
import { activeConnections, connectionKey } from './connections';
import { branchesFor } from './branches';
import { layoutsFor } from './layout';
import { listMachines, refreshCoreMachines, type Machine } from './machines';
import { formatPane } from './address';
import { readState, seenStatus } from '../state-store';
import type { PaneNode, TabLayout, TabNode, WorkspaceNode } from '#lib/types.js';

/**
 * The whole session as herdr sees it: workspaces, their tabs, their panes.
 *
 * `agent.list` returns only panes herdr has DETECTED an agent in, which is
 * why a pane running a shell, a log tail or a build was invisible in bordr
 * while sitting in the same tab in the terminal (measured: 21 panes, 14 of
 * them agents). `pane.list` returns every pane and already carries the agent
 * fields where there is one, so a single call answers both questions.
 */
/**
 * Per-machine trees, last known good.
 *
 * A machine's tree is served from here and refreshed in the BACKGROUND. The
 * request never waits on ssh: a machine that is down took an 8s connect
 * timeout with it, on a tree that polls every five seconds, which made the
 * whole sidebar crawl whenever anything was unreachable.
 */
const cached = new Map<string, { at: number; workspaces: WorkspaceNode[] }>();
const refreshing = new Set<string>();
/** How stale a machine's tree may get before a refresh is kicked off. */
const REFRESH_MS = 4000;

function refreshMachines(): void {
	void (async () => {
		let connections: Awaited<ReturnType<typeof activeConnections>>;
		try {
			connections = await activeConnections();
		} catch {
			return;
		}
		const live = new Set(connections.map((c) => connectionKey(c.machine)));
		// Forget a machine that has gone away, so its panes stop being listed.
		for (const id of [...cached.keys()]) if (!live.has(id)) cached.delete(id);

		await Promise.all(
			connections.map(async (c) => {
				const entry = cached.get(connectionKey(c.machine));
				if (entry && Date.now() - entry.at < REFRESH_MS) return;
				if (refreshing.has(connectionKey(c.machine))) return;
				refreshing.add(connectionKey(c.machine));
				try {
					const workspaces = await treeFor(c.client, c.machine.id, c.machine.label, c.machine);
					if (enabledKeys().has(connectionKey(c.machine)))
						cached.set(connectionKey(c.machine), { at: Date.now(), workspaces });
				} catch (e) {
					// Named, not swallowed: a machine that answers the forward
					// but not the protocol is a different problem from one that
					// is off. Its last good tree stands until it is gone.
					console.error(`bordr: machine ${c.machine.label} tree failed —`, String(e));
				} finally {
					refreshing.delete(connectionKey(c.machine));
				}
			})
		);
	})();
}

function enabledKeys(): Set<string> {
	return new Set(
		listMachines()
			.filter((m) => m.enabled)
			.map(connectionKey)
	);
}

/**
 * A space named `~` or `D:` (herdr names it after its folder) takes its first
 * named tab's name instead, which is what the work was called. A space with
 * no named tab keeps herdr's name: `D:` still beats a raw id.
 */
function spaceLabel(label: string, tabs: TabNode[]): string {
	if (!isDefaultSpaceName(label) || /^\d+$/.test(label)) return label;
	return tabs.map((t) => tabName(t.label)).find((name) => name && !/^\d+$/.test(name)) ?? label;
}

export async function paneTree(): Promise<WorkspaceNode[]> {
	// This host is always read live: it is local, it is fast, and it is the
	// one that has to be right.
	const local = await treeFor(getClient(), '', '');
	void refreshCoreMachines();
	refreshMachines();
	const enabled = enabledKeys();
	const remote = [...cached]
		.filter(([key]) => enabled.has(key))
		.flatMap(([, entry]) => entry.workspaces);
	return [...local, ...remote];
}

async function treeFor(
	herdr: HerdrClient,
	machineId: string,
	machineLabel: string,
	machine?: Machine
): Promise<WorkspaceNode[]> {
	const [workspaces, tabs, panes, layouts] = await Promise.all([
		herdr.request<{ workspaces: Record<string, unknown>[] }>('workspace.list'),
		herdr.request<{ tabs: Record<string, unknown>[] }>('tab.list'),
		herdr.request<{ panes: Record<string, unknown>[] }>('pane.list'),
		// A tab is a SPLIT, not a list. Without this the desktop can only show
		// the panes as chips and guess at the arrangement.
		layoutsFor(machineId).catch(() => new Map<string, TabLayout>())
	]);

	const byTab = new Map<string, PaneNode[]>();
	const read = readState();
	for (const raw of panes.panes) {
		const agent = String(raw.agent ?? '');
		const paneId = formatPane(machineId, String(raw.pane_id ?? ''));
		const node: PaneNode = {
			// Addressed for bordr, not for herdr: a remote pane carries its
			// machine so every route can find its way back to the right server.
			paneId,
			tabId: formatPane(machineId, String(raw.tab_id ?? '')),
			workspaceId: formatPane(machineId, String(raw.workspace_id ?? '')),
			// A pane with no agent is a shell: it has a screen and takes keys,
			// but there is no transcript, status or picker to be had.
			agent,
			hasAgent: agent !== '',
			status: agent
				? seenStatus(
						String(raw.agent_status ?? 'unknown'),
						Number(raw.state_change_seq ?? 0),
						read[paneId]
					)
				: 'shell',
			title: String(raw.terminal_title_stripped ?? raw.terminal_title ?? ''),
			// foreground_cwd, not cwd: `cwd` is where the shell was LAUNCHED, so a
			// pane opened in ~ and then cd'd into a repo still reported ~ — which
			// left the workspace's branch blank and its pane chip labelled "tony".
			cwd: String(raw.foreground_cwd || raw.cwd || ''),
			focused: raw.focused === true,
			...(raw.name ? { name: String(raw.name) } : {}),
			...(raw.parent_pane_id && raw.parent_pane_id !== raw.pane_id
				? { parentPaneId: formatPane(machineId, String(raw.parent_pane_id)) }
				: {})
		};
		const list = byTab.get(node.tabId);
		if (list) list.push(node);
		else byTab.set(node.tabId, [node]);
	}

	const byWorkspace = new Map<string, TabNode[]>();
	for (const raw of tabs.tabs) {
		const tabId = formatPane(machineId, String(raw.tab_id ?? ''));
		const node: TabNode = {
			tabId,
			workspaceId: formatPane(machineId, String(raw.workspace_id ?? '')),
			label: String(raw.label ?? ''),
			number: Number(raw.number ?? 0),
			focused: raw.focused === true,
			panes: byTab.get(tabId) ?? [],
			layout: layouts.get(tabId)
		};
		const list = byWorkspace.get(node.workspaceId);
		if (list) list.push(node);
		else byWorkspace.set(node.workspaceId, [node]);
	}

	const nodes = workspaces.workspaces.map((raw) => {
		const workspaceId = formatPane(machineId, String(raw.workspace_id ?? ''));
		// herdr 0.9.1+ names the repository each workspace sits in. A pane's cwd
		// cannot say that: two worktrees of one repo have nothing in common.
		const wt = raw.worktree as Record<string, unknown> | undefined;
		return {
			workspaceId,
			machine: machineLabel,
			label: spaceLabel(String(raw.label ?? ''), byWorkspace.get(workspaceId) ?? []),
			number: Number(raw.number ?? 0),
			focused: raw.focused === true,
			branch: '',
			ahead: 0,
			behind: 0,
			worktree:
				wt && typeof wt.repo_key === 'string'
					? {
							repoKey: wt.repo_key,
							repoName: String(wt.repo_name ?? ''),
							linked: wt.is_linked_worktree === true
						}
					: undefined,
			tabs: (byWorkspace.get(workspaceId) ?? []).sort((a, b) => a.number - b.number)
		} satisfies WorkspaceNode;
	});

	// herdr prints the branch under each workspace name but does not serve it
	// over the socket (workspace.get returns label, counts and status, no
	// branch), so bordr reads git itself from the workspace's directory.
	const dirs = new Map(nodes.map((n) => [n.workspaceId, workspaceDir(n)]));
	const found = await branchesFor(machine ?? null, [...dirs.values()]);
	for (const node of nodes) {
		const info = found.get(dirs.get(node.workspaceId) ?? '');
		if (!info) continue;
		node.branch = info.branch;
		node.ahead = info.ahead;
		node.behind = info.behind;
		// Herdr's own word on worktrees wins. Core says nothing, so git fills in.
		if (!node.worktree && info.repo)
			node.worktree = {
				repoKey: info.repo.key,
				repoName: info.repo.name,
				linked: info.repo.linked
			};
	}
	return nodes;
}

/** A workspace's directory: the cwd of the first pane herdr lists under it. */
function workspaceDir(node: WorkspaceNode): string {
	for (const tab of node.tabs) for (const pane of tab.panes) if (pane.cwd) return pane.cwd;
	return '';
}
