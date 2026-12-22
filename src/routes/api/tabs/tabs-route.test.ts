import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CoreClient } from '#lib/server/herdr/core.js';
import { POST } from './+server';

const request = vi.fn();
let client: object;
vi.mock('#lib/server/herdr/index.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/server/herdr/index.js')>()),
	clientFor: async () => client
}));

/** The route asks `instanceof CoreClient`, so the stand-in has to pass that. */
const core = () => Object.assign(Object.create(CoreClient.prototype), { request });

/** What `tab.create` was sent for one press of `+`. */
async function sent(workspaceId: string, paneId: string) {
	const res = await POST({
		request: new Request('http://bordr.test/api/tabs', {
			method: 'POST',
			body: JSON.stringify({ workspaceId, paneId })
		})
	} as unknown as Parameters<typeof POST>[0]);
	expect(res.status).toBe(200);
	return request.mock.calls[0];
}

describe('POST /api/tabs', () => {
	beforeEach(() => {
		request.mockReset().mockResolvedValue({ root_pane: { pane_id: 't9' } });
		client = core();
	});

	it("tells core which pane you were on, when it is on the workspace's machine", async () => {
		expect(await sent('sp1', 't1')).toEqual(['tab.create', { workspace_id: 'sp1', pane_id: 't1' }]);
		request.mockClear();
		expect(await sent('mac~sp1', 'mac~t1')).toEqual([
			'tab.create',
			{ workspace_id: 'sp1', pane_id: 't1' }
		]);
	});

	it("leaves out a pane on another machine, falling back to the workspace's own", async () => {
		expect(await sent('mac~sp1', 't1')).toEqual(['tab.create', { workspace_id: 'sp1' }]);
		request.mockClear();
		expect(await sent('sp1', 'mac~t1')).toEqual(['tab.create', { workspace_id: 'sp1' }]);
	});

	it('leaves the pane out for the herdr TUI, which does not take one', async () => {
		client = { request };
		expect(await sent('w1', 'w1:p1')).toEqual(['tab.create', { workspace_id: 'w1' }]);
	});
});
