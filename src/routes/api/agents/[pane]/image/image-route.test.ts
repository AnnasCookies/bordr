import { error } from '@sveltejs/kit';
import { beforeEach, expect, it, vi } from 'vitest';

const { mkdirSync, promptAgent, putFile, readdirSync, writeFile } = vi.hoisted(() => ({
	mkdirSync: vi.fn(),
	promptAgent: vi.fn(),
	putFile: vi.fn(),
	readdirSync: vi.fn(() => []),
	writeFile: vi.fn()
}));
class HerdrRequestError extends Error {}
vi.mock('#lib/server/herdr/index.js', () => ({
	HerdrRequestError,
	MAX_REMOTE_FILE_BYTES: 8 * 1024 * 1024,
	promptAgent,
	putFile,
	rawAgent: vi.fn(async () => ({ bordr_read_scope: 'scope-1' }))
}));
vi.mock('node:fs/promises', () => ({ unlink: vi.fn(async () => undefined), writeFile }));
vi.mock('node:fs', async (original) => ({
	...(await original<typeof import('node:fs')>()),
	mkdirSync,
	readdirSync
}));

const post = async (pane: string, file: File) => {
	const { POST } = await import('./+server');
	const body = new FormData();
	body.set('file', file);
	const request = new Request('http://x', { method: 'POST', body });
	return POST({ params: { pane }, request } as never);
};
const shot = (bytes = 3) => new File([new Uint8Array(bytes)], 'shot.png', { type: 'image/png' });

beforeEach(() => vi.clearAllMocks());

it('sends a file for another machine there, and prompts with the path it landed at', async () => {
	putFile.mockResolvedValueOnce('C:\\files\\t1\\shot.png');
	await post('mac~t1', shot());
	expect(putFile).toHaveBeenCalledWith(
		'mac~t1',
		expect.stringMatching(/\.png$/),
		expect.anything(),
		'scope-1'
	);
	expect(promptAgent.mock.calls[0][2]).toBe('scope-1');
	expect(writeFile).not.toHaveBeenCalled();
	expect(promptAgent.mock.calls[0][1]).toContain('C:\\files\\t1\\shot.png');
});

it('keeps a local file on this disk', async () => {
	await post('t1', shot());
	expect(putFile).not.toHaveBeenCalled();
	expect(mkdirSync).toHaveBeenCalledTimes(1);
	expect(readdirSync).toHaveBeenCalledTimes(1);
	expect(writeFile).toHaveBeenCalledTimes(1);
});

it('does not create or prune the local upload spool for a remote pane', async () => {
	putFile.mockResolvedValueOnce('/remote/shot.png');
	await post('mac~t1', shot());
	expect(mkdirSync).not.toHaveBeenCalled();
	expect(readdirSync).not.toHaveBeenCalled();
});

it('refuses a file over the remote cap with its own message, not a 413', async () => {
	await expect(post('mac~t1', shot(8 * 1024 * 1024 + 1))).rejects.toMatchObject({
		status: 400,
		body: { message: expect.stringMatching(/over 8 MB/) }
	});
	expect(putFile).not.toHaveBeenCalled();
});

it('gives the remote 8 MB reason even above the local 15 MB cap, while local panes still get 413', async () => {
	await expect(post('mac~t1', shot(16 * 1024 * 1024))).rejects.toMatchObject({
		status: 400,
		body: { message: expect.stringMatching(/over 8 MB/) }
	});
	expect(putFile).not.toHaveBeenCalled();

	await expect(post('t1', shot(16 * 1024 * 1024))).rejects.toMatchObject({ status: 413 });
	expect(writeFile).not.toHaveBeenCalled();
});

it('prompts nothing when the file could not be sent', async () => {
	const log = vi.spyOn(console, 'error').mockImplementation(() => {});
	try {
		putFile.mockRejectedValueOnce(new HerdrRequestError('no such terminal'));
		await expect(post('mac~t1', shot())).rejects.toMatchObject({ status: 409 });
		putFile.mockResolvedValueOnce(null);
		await expect(post('mac~t1', shot())).rejects.toMatchObject({ status: 409 });
		expect(promptAgent).not.toHaveBeenCalled();
	} finally {
		log.mockRestore();
	}
});

it('turns a transfer timeout or hang-up into 409 with the reason and logs it', async () => {
	const log = vi.spyOn(console, 'error').mockImplementation(() => {});
	try {
		const timeout = new Error('herdr-core request timed out: terminal.put');
		putFile.mockRejectedValueOnce(timeout);
		await expect(post('mac~t1', shot())).rejects.toMatchObject({
			status: 409,
			body: {
				message:
					'could not send the file to that machine: herdr-core request timed out: terminal.put'
			}
		});
		expect(log).toHaveBeenCalledWith('bordr: sending a file to another machine failed:', timeout);
		log.mockClear();

		putFile.mockImplementationOnce(async () => {
			throw error(409, 'the pane target changed before input could be sent');
		});
		await expect(post('mac~t1', shot())).rejects.toMatchObject({
			status: 409,
			body: { message: 'the pane target changed before input could be sent' }
		});
		expect(log).not.toHaveBeenCalled();
		expect(promptAgent).not.toHaveBeenCalled();
	} finally {
		log.mockRestore();
	}
});
