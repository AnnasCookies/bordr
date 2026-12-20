import { agentTitle, STATUS_ORDER } from '#lib/grouping.js';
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
						all.some((p) => (live.get(p.paneId)?.status ?? p.status) === s)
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
					where: [w.machine, space, tab].filter(Boolean).join(' · '),
					agent: p.agent,
					status: a?.status ?? p.status,
					text: text(
						title,
						p.title,
						p.name,
						p.agent,
						p.cwd,
						tab,
						space,
						w.machine,
						a?.preview,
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
	const named = (row: Found) => words.every((w) => row.title.toLowerCase().includes(w));
	return rows
		.filter((row) => words.every((w) => row.text.includes(w)))
		.sort((a, b) => Number(named(b)) - Number(named(a)))
		.slice(0, limit);
}
