import { expect, it, vi } from 'vitest';

vi.mock('#lib/server/herdr/index.js', () => ({
	HerdrRequestError: class extends Error {},
	promptAgent: vi.fn(async () => {
		throw new Error('herdr-core request timed out: terminal.send');
	}),
	readVisible: vi.fn(async () => '')
}));

it('reports a send core has not confirmed as maybe-arriving, not an internal error', async () => {
	const { POST } = await import('./+server');
	const request = new Request('http://x', { method: 'POST', body: JSON.stringify({ text: 'hi' }) });
	await expect(POST({ params: { pane: 't1' }, request } as never)).rejects.toMatchObject({
		status: 504,
		body: { message: expect.stringMatching(/may still arrive/) }
	});
});
