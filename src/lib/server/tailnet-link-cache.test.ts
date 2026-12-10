import { afterEach, expect, it, vi } from 'vitest';

const execFile = vi.fn();
vi.mock('node:child_process', () => ({ execFile }));

afterEach(() => {
	vi.useRealTimers();
	execFile.mockReset();
});

it('keeps a failed tailscale call for a while, so a broken one is not started on every request', async () => {
	vi.useFakeTimers();
	vi.resetModules();
	const { linkFor } = await import('./tailnet-link');
	execFile.mockImplementation((_cmd, _args, _opts, done) =>
		done(Object.assign(new Error('missing'), { code: 'ENOENT' }))
	);
	expect(await linkFor('::1')).toEqual({
		path: 'local',
		reason: 'tailscale is not installed here'
	});
	expect(await linkFor('100.70.1.2')).toMatchObject({ path: 'unknown' });
	expect(execFile).toHaveBeenCalledTimes(1);

	vi.advanceTimersByTime(10_001);
	await linkFor('100.70.1.2');
	expect(execFile).toHaveBeenCalledTimes(2);
});
