import { expect, it, vi } from 'vitest';
import type { HerdrClient } from './client';
import type { Machine } from './machines';
import { remoteAgentSnapshot, toSummary } from './index';
vi.mock('./machines', () => ({ listMachines: () => [] }));

it("addresses a remote machine's agents as its panes and keeps their scope", async () => {
	const client = {
		sourceScope: 'pc-target',
		request: vi.fn(async (method: string) =>
			method === 'agent.list'
				? { agents: [{ pane_id: 'w8:p1', workspace_id: 'w8', tab_id: 'w8:t1', agent: 'claude' }] }
				: method === 'workspace.list'
					? { workspaces: [{ workspace_id: 'w8', label: 'ccd' }] }
					: { tabs: [] }
		)
	} as unknown as HerdrClient;
	const snap = await remoteAgentSnapshot(client, { id: 'pc', label: 'PC' } as Machine);
	expect(snap.label).toBe('PC');
	const summary = toSummary(snap.agents[0], snap.labels, snap.tabs);
	expect(summary.paneId).toBe('pc~w8:p1');
	expect(summary.workspaceId).toBe('pc~w8');
	expect(summary.workspaceLabel).toBe('ccd');
	expect(summary.readScope).toBe('pc-target');
});
