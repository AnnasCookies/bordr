import { expect, it, vi } from 'vitest';

const { promptAgent, SendNotConfirmedError } = vi.hoisted(() => {
	class SendNotConfirmedError extends Error {}
	return { promptAgent: vi.fn(), SendNotConfirmedError };
});
vi.mock('#lib/server/herdr/index.js', () => ({
	HerdrRequestError: class extends Error {},
	SendNotConfirmedError,
	promptAgent,
	readVisible: vi.fn(async () => '')
}));

const post = async () => {
	const { POST } = await import('./+server');
	const request = new Request('http://x', { method: 'POST', body: JSON.stringify({ text: 'hi' }) });
	return POST({ params: { pane: 't1' }, request } as never);
};

it('reports a send core has not confirmed as maybe-arriving, not an internal error', async () => {
	promptAgent.mockRejectedValueOnce(
		new SendNotConfirmedError('herdr-core request timed out: terminal.send')
	);
	await expect(post()).rejects.toMatchObject({
		status: 504,
		body: { message: expect.stringMatching(/may still arrive/) }
	});
});

it('does not say it may still arrive when the timeout came before anything was sent', async () => {
	promptAgent.mockRejectedValueOnce(new Error('herdr-core request timed out: terminal.list'));
	await expect(post()).rejects.toThrow(/terminal.list/);
});
