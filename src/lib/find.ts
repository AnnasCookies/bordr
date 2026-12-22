import { agentTitle, familyStatus, STATUS_ORDER } from '#lib/grouping.js';
import { tabName } from '#lib/tab-label.js';
import type { AgentSummary, WorkspaceNode } from '#lib/types.js';

/**
 * Find a space, an agent or a terminal by any of its names.
 *
 * The tree and the home list each show a filtered view (folded sections,
 * hidden shells, hidden sub-agents), so something you know the name of can be
 * on neither. This looks at everything the browser already holds, whatever the
 * display settings hide. It matches names, not what was said: the words inside
 * a conversation are `/search`.
 */
export interface Found {
	kind: 'space' | 'agent' | 'terminal';
	/** Where the row goes: the pane itself, or a space's first agent. */
	paneId: string;
	title: string;
	/** The pane's own name, which the title need not carry. */
	name?: string;
	/** Machine, space and tab, for telling two same-named rows apart. */
	where: string;
	/** Harness kind, or '' for a space or a shell. */
	agent: string;
	status: string;
	/** Everything searchable, lower case. */
	text: string;
}

const text = (...parts: (string | undefined)[]) => parts.filter(Boolean).join('\n').toLowerCase();

export function findable(workspaces: WorkspaceNode[], agents: AgentSummary[]): Found[] {
	const live = new Map(agents.map((a) => [a.paneId, a]));
	const spaces: Found[] = [];
	const panes: Found[] = [];
	for (const w of workspaces) {
		const space = w.label || w.workspaceId;
		const all = w.tabs.flatMap((t) => t.panes);
		// Same landing as the tree's workspace row: an agent before a shell.
		const first = all.find((p) => p.hasAgent) ?? all[0];
		if (first)
			spaces.push({
				kind: 'space',
				paneId: first.paneId,
				title: space,
				where: w.machine,
				agent: '',
				// The most pressing state in it, live where the stream has one.
				status:
					STATUS_ORDER.find((s) =>
						all.some(
							(p) =>
								familyStatus({
									status: live.get(p.paneId)?.status ?? p.status,
									parentPaneId: p.parentPaneId
								}) === s
						)
					) ?? 'idle',
				text: text(space, w.machine, w.branch, w.worktree?.repoName, 'space')
			});
		for (const t of w.tabs) {
			// A default tab is named for its own number, which finds nothing.
			const tab = /^\d+$/.test(tabName(t.label)) ? '' : tabName(t.label);
			for (const p of t.panes) {
				const a = live.get(p.paneId);
				const title = p.hasAgent
					? agentTitle(a?.title ?? p.title, space, p.paneId, p.agent)
					: p.name || p.title || p.cwd || p.paneId;
				panes.push({
					kind: p.hasAgent ? 'agent' : 'terminal',
					paneId: p.paneId,
					title,
					name: p.name,
					where: [w.machine, space, tab].filter(Boolean).join(' · '),
					agent: p.agent,
					status: familyStatus({
						status: a?.status ?? p.status,
						parentPaneId: p.parentPaneId
					}),
					text: text(
						title,
						p.title,
						p.name,
						p.agent,
						p.cwd,
						// Where the agent was started; `p.cwd` is where it is now.
						a?.cwd,
						tab,
						space,
						w.machine,
						a?.preview,
						...(a?.statusRows ?? []),
						a?.branch,
						p.hasAgent ? 'agent' : 'terminal shell'
					)
				});
			}
		}
	}
	return [...spaces, ...panes];
}

/** Every word must appear somewhere; a match in the name itself comes first. */
export function find(rows: Found[], query: string, limit = 40): Found[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (words.length === 0) return [];
	const named = (row: Found) => {
		const names = text(row.title, row.name);
		return words.every((w) => names.includes(w));
	};
	return rows
		.filter((row) => words.every((w) => row.text.includes(w)))
		.sort((a, b) => Number(named(b)) - Number(named(a)))
		.slice(0, limit);
}
