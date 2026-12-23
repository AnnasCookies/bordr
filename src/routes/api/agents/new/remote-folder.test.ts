import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HerdrRequestError } from '#lib/server/herdr/client.js';
import { coreCall } from '#lib/server/herdr/core-wire.js';
import { remoteFolder } from './remote-folder.js';

vi.mock('#lib/server/herdr/core-wire.js', () => ({ coreCall: vi.fn() }));
const call = vi.mocked(coreCall);
const machine = {
	id: 'remote',
	label: 'Remote',
	target: 'remote',
	session: 'core',
	enabled: true,
	core: { socket: '/fixture/core.sock', state: 'connected' }
};

beforeEach(() => {
	call.mockReset();
});
let scratch: string | undefined;
afterEach(() => {
	if (scratch) rmSync(scratch, { recursive: true, force: true });
	scratch = undefined;
});

it.skipIf(process.platform === 'win32')(
	'uses physical paths on Linux and keeps typed paths literal',
	async () => {
		scratch = mkdtempSync(join(tmpdir(), 'bordr-remote-folder-'));
		const home = join(scratch, 'home');
		const outside = join(scratch, 'home-other');
		const literal = "repo 'quotes'; $(literal)";
		mkdirSync(home);
		mkdirSync(outside);
		mkdirSync(join(home, literal));
		writeFileSync(join(home, 'file'), '');
		symlinkSync(outside, join(home, 'escape'), 'dir');
		symlinkSync(join(home, literal), join(home, 'internal'), 'dir');

		call.mockImplementation(async (_socket, method, params) => {
			expect(method).toBe('machine.exec');
			const { argv, env, on } = params as {
				argv: string[];
				env: Record<string, string>;
				on: string;
			};
			expect(on).toBe(machine.id);
			const [program, ...args] = argv;
			const result = spawnSync(program, args, { env: { ...process.env, ...env, HOME: home } });
			if (result.error) throw result.error;
			return { code: result.status, stdout: result.stdout.toString('base64') };
		});

		await expect(remoteFolder(machine, '')).resolves.toBe(home);
		await expect(remoteFolder(machine, `~/${literal}`)).resolves.toBe(join(home, literal));
		await expect(remoteFolder(machine, 'internal')).resolves.toBe(join(home, literal));
		for (const folder of [outside, '../home-other', 'escape', 'escape/..']) {
			await expect(remoteFolder(machine, folder)).rejects.toMatchObject({
				status: 400,
				body: { message: 'Folder must be inside your home directory on Remote' }
			});
		}
		await expect(remoteFolder(machine, 'file')).rejects.toMatchObject({
			status: 400,
			body: { message: 'Folder does not exist on Remote' }
		});
	}
);

const windowsHome = String.raw`\\?\C:\Users\Sam`;

it.each([
	['', windowsHome, true],
	[String.raw`C:\Users\Sam\Project é`, String.raw`${windowsHome}\Project é`, true],
	[String.raw`..\Sam-other`, String.raw`${windowsHome}-other`, false],
	['junction', String.raw`\\?\D:\outside`, false]
] as const)(
	'checks the final Windows directory reported for %s',
	async (typed, folder, allowed) => {
		call.mockRejectedValueOnce(new HerdrRequestError('spawn_failed', 'cannot start sh'));
		call.mockResolvedValueOnce({
			code: 0,
			stdout: Buffer.from(`${windowsHome}\0${folder}`).toString('base64')
		});
		const result = remoteFolder(machine, typed);
		// Handed back without the `\\?\` long-path prefix, which cmd.exe refuses.
		if (allowed) await expect(result).resolves.toBe(folder.replace('\\\\?\\', ''));
		else await expect(result).rejects.toMatchObject({ status: 400 });
		expect(call).toHaveBeenLastCalledWith(
			machine.core.socket,
			'machine.exec',
			expect.objectContaining({
				on: machine.id,
				argv: [
					'powershell.exe',
					'-NoProfile',
					'-NonInteractive',
					'-EncodedCommand',
					expect.any(String)
				],
				env: { BORDR_START_FOLDER: typed }
			}),
			20_000
		);
	}
);

it('reports a failed remote check without treating it as a bad folder', async () => {
	const failure = new HerdrRequestError('unavailable', 'Remote link went down');
	call.mockRejectedValueOnce(failure);
	await expect(remoteFolder(machine, 'repo')).rejects.toBe(failure);
	expect(call).toHaveBeenCalledTimes(1);
});

const answer = (text: string) => ({ code: 0, stdout: Buffer.from(text).toString('base64') });

it('refuses a home that is the whole disk', async () => {
	call.mockResolvedValueOnce(answer('/\0/etc'));
	await expect(remoteFolder(machine, '/etc')).rejects.toMatchObject({ status: 503 });
});

it('asks PowerShell when the shell that answers is Git Bash or Cygwin', async () => {
	call.mockResolvedValueOnce({ code: 42, stdout: '' });
	call.mockResolvedValueOnce(answer(`${windowsHome}\0${windowsHome}`));
	await expect(remoteFolder(machine, '')).resolves.toBe(String.raw`C:\Users\Sam`);
	expect(call).toHaveBeenCalledTimes(2);
});

it.each(['timed_out', 'truncated'])('does not trust a folder check that was %s', async (flag) => {
	call.mockResolvedValueOnce({ ...answer('/home/u\0/home/u'), [flag]: true });
	await expect(remoteFolder(machine, '')).rejects.toMatchObject({ status: 503 });
});
