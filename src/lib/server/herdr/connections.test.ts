import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Every ssh spawned, and a child that does nothing until told to. */
const ssh = vi.hoisted(() => ({
	spawned: [] as Array<{ args: string[]; child: FakeChild }>
}));

interface FakeChild extends EventEmitter {
	stdout: EventEmitter;
	stderr: EventEmitter;
	kill: ReturnType<typeof vi.fn>;
}

vi.mock('node:child_process', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:child_process')>();
	return {
		...actual,
		spawn: vi.fn((_command: string, args: string[]) => {
			const child = Object.assign(new EventEmitter(), {
				stdout: new EventEmitter(),
				stderr: new EventEmitter(),
				kill: vi.fn(() => true)
			}) as FakeChild;
			ssh.spawned.push({ args, child });
			return child;
		})
	};
});

const policy = vi.hoisted(() => ({
	machines: [{ id: 'a', label: 'tm-dev', target: 'tm-dev', session: 'default', enabled: true }]
}));
vi.mock('./machines', () => ({
	listMachines: () => policy.machines,
	refreshCoreMachines: async () => {}
}));

vi.mock('#lib/server/env.js', () => ({ env: {} }));

const saved = {
	runtime: process.env.XDG_RUNTIME_DIR,
	data: process.env.BORDR_DATA_DIR,
	port: process.env.PORT
};
let base: string;

beforeEach(() => {
	ssh.spawned.length = 0;
	base = mkdtempSync(join(tmpdir(), 'bordr-runtime-'));
	process.env.XDG_RUNTIME_DIR = base;
});

afterEach(() => {
	vi.useRealTimers();
	rmSync(base, { recursive: true, force: true });
	for (const [key, value] of [
		['XDG_RUNTIME_DIR', saved.runtime],
		['BORDR_DATA_DIR', saved.data],
		['PORT', saved.port]
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

const MACHINE = {
	id: 'a',
	label: 'tm-dev',
	target: 'tm-dev',
	session: 'default',
	enabled: true
};

describe('runtimeDir', () => {
	/**
	 * A host can run `bordr` and `bordr-work` as the same user. A shared
	 * directory let one instance's connect delete the socket, and cancel the
	 * forward, that the other was using.
	 */
	it('gives each instance its own directory', async () => {
		const { runtimeDir } = await import('./connections');
		process.env.BORDR_DATA_DIR = '/srv/bordr/.data';
		process.env.PORT = '5173';
		const first = runtimeDir();
		process.env.BORDR_DATA_DIR = '/srv/bordr-work/.data';
		process.env.PORT = '5174';
		const second = runtimeDir();
		expect(first).not.toBe(second);
		expect(first.startsWith(join(base, 'bordr-machines'))).toBe(true);
		// The same instance finds the same directory again after a restart.
		process.env.BORDR_DATA_DIR = '/srv/bordr/.data';
		process.env.PORT = '5173';
		expect(runtimeDir()).toBe(first);
	});

	it('keeps the directories private to this user', async () => {
		const { runtimeDir } = await import('./connections');
		const dir = runtimeDir();
		expect(statSync(dir).mode & 0o777).toBe(0o700);
		expect(statSync(join(base, 'bordr-machines')).mode & 0o777).toBe(0o700);
	});

	it('tightens a directory of its own that has been loosened', async () => {
		const { runtimeDir } = await import('./connections');
		const dir = runtimeDir();
		chmodSync(dir, 0o755);
		expect(runtimeDir()).toBe(dir);
		expect(statSync(dir).mode & 0o777).toBe(0o700);
	});

	/** A link could point the control sockets somewhere another user can reach. */
	it('refuses a symlink where its directory should be', async () => {
		const { runtimeDir } = await import('./connections');
		const dir = runtimeDir();
		rmSync(dir, { recursive: true });
		const elsewhere = mkdtempSync(join(tmpdir(), 'bordr-elsewhere-'));
		try {
			symlinkSync(elsewhere, dir);
			expect(() => runtimeDir()).toThrow(/not a directory/);
		} finally {
			rmSync(elsewhere, { recursive: true, force: true });
		}
	});
});

/** The script runs on the far machine, so it is run here against a home of its own. */
describe.skipIf(process.platform === 'win32')('finding a codex transcript over ssh', () => {
	const ID = '0b7a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d';

	it.each([`rollout-2026-09-03T10-00-00-${ID}.jsonl`, `${ID}.jsonl`])(
		'finds %s and nothing for another id',
		async (name) => {
			const { remoteTranscriptTail } = await import('./connections');
			const day = join(base, '.codex', 'sessions', '2026', '09', '03');
			mkdirSync(day, { recursive: true });
			writeFileSync(join(day, name), 'the transcript\n');
			const run = (id: string) => {
				// Never answered: only the command handed to ssh is wanted.
				void remoteTranscriptTail(MACHINE, 'codex', id, 1024);
				const { args, child } = ssh.spawned.at(-1)!;
				child.emit('exit', 1);
				return spawnSync('sh', ['-c', args.at(-1)!], {
					env: { HOME: base, PATH: process.env.PATH },
					encoding: 'utf8',
					timeout: 10_000
				});
			};
			expect(run(ID)).toMatchObject({ status: 0, stdout: 'the transcript\n' });
			expect(run('ffffffff-ffff-4fff-8fff-ffffffffffff')).toMatchObject({ status: 1, stdout: '' });
		}
	);
});

describe('ssh arguments', () => {
	/** A target of `-oProxyCommand=…` must stay a host name, never an option. */
	it('puts the target after --, then the command', async () => {
		const { sshArgs } = await import('./connections');
		expect(sshArgs(['-o', 'BatchMode=yes'], '-oProxyCommand=touch /tmp/x', ['uptime'])).toEqual([
			'-o',
			'BatchMode=yes',
			'--',
			'-oProxyCommand=touch /tmp/x',
			'uptime'
		]);
	});

	it('runs a remote command with the target after --', async () => {
		const { runOn } = await import('./connections');
		const pending = runOn(MACHINE, 'echo hi');
		const { args, child } = ssh.spawned[0];
		const at = args.indexOf('--');
		expect(at).toBeGreaterThan(-1);
		expect(args.slice(at)).toEqual(['--', 'tm-dev', 'echo hi']);
		child.stdout.emit('data', Buffer.from('hi\n'));
		child.emit('exit', 0);
		expect(await pending).toBe('hi\n');
	});
});

describe('cancelForward', () => {
	function controlFile(): string {
		const path = join(base, 'a.ctl');
		writeFileSync(path, '');
		return path;
	}

	/**
	 * A wedged master used to be waited out and then abandoned, leaving one
	 * hung ssh behind per connect attempt.
	 */
	it('kills an ssh that never answers, and still lets the connect go on', async () => {
		vi.useFakeTimers();
		const { cancelForward } = await import('./connections');
		let settled = false;
		const pending = cancelForward(
			controlFile(),
			'/run/a.sock',
			'/home/u/herdr.sock',
			'tm-dev'
		).then(() => (settled = true));
		const { args, child } = ssh.spawned[0];
		expect(args.slice(-2)).toEqual(['--', 'tm-dev']);

		await vi.advanceTimersByTimeAsync(3_999);
		expect(child.kill).not.toHaveBeenCalled();
		expect(settled).toBe(false);

		await vi.advanceTimersByTimeAsync(1);
		await pending;
		expect(child.kill).toHaveBeenCalledTimes(1);
		expect(settled).toBe(true);
	});

	it('clears its timer when ssh answers in time', async () => {
		vi.useFakeTimers();
		const { cancelForward } = await import('./connections');
		const pending = cancelForward(controlFile(), '/run/a.sock', '/home/u/herdr.sock', 'tm-dev');
		const { child } = ssh.spawned[0];
		child.emit('exit', 0);
		await pending;
		expect(vi.getTimerCount()).toBe(0);
		expect(child.kill).not.toHaveBeenCalled();
	});

	it('clears its timer when ssh cannot be started', async () => {
		vi.useFakeTimers();
		const { cancelForward } = await import('./connections');
		const pending = cancelForward(controlFile(), '/run/a.sock', '/home/u/herdr.sock', 'tm-dev');
		ssh.spawned[0].child.emit('error', new Error('ENOENT'));
		await pending;
		expect(vi.getTimerCount()).toBe(0);
	});

	it('spawns nothing when there is no control master to ask', async () => {
		const { cancelForward } = await import('./connections');
		await cancelForward(join(base, 'missing.ctl'), '/run/a.sock', '/r.sock', 'tm-dev');
		expect(ssh.spawned).toHaveLength(0);
	});
});

describe('cached permission identity (pre-existing defect)', () => {
	it('separates target and session and rejects removed machines without SSH', async () => {
		const { connectionKey, ensureConnection, runOn } = await import('./connections');
		expect(connectionKey(MACHINE)).not.toBe(connectionKey({ ...MACHINE, target: 'other' }));
		expect(connectionKey(MACHINE)).not.toBe(connectionKey({ ...MACHINE, session: 'other' }));
		const saved = policy.machines;
		try {
			policy.machines = [];
			expect(await ensureConnection('a')).toBeNull();
			expect(await runOn(MACHINE, 'true')).toBeNull();
			expect(ssh.spawned).toHaveLength(0);
		} finally {
			policy.machines = saved;
		}
	});
});

it('revokes an already-live cached connection before reuse or command dispatch', async () => {
	const { ensureConnection, connectionFor, connectionKey, runOn } = await import('./connections');
	const pending = ensureConnection('a');
	await vi.waitFor(() => expect(ssh.spawned).toHaveLength(1));
	ssh.spawned[0].child.stdout.emit('data', '/fixture/home');
	ssh.spawned[0].child.emit('exit', 0);
	await vi.waitFor(() => expect(ssh.spawned).toHaveLength(2));
	const forward = ssh.spawned[1];
	const socket = forward.args[forward.args.indexOf('-L') + 1].split(':')[0];
	writeFileSync(socket, 'fixture socket');
	forward.child.emit('exit', 0);
	expect(await pending).not.toBeNull();
	expect(connectionFor('a')).toBeDefined();
	const captured = connectionFor('a')!;
	expect(captured.client.sourceScope).toBe(connectionKey(MACHINE));
	const previous = policy.machines;
	try {
		policy.machines = [{ ...MACHINE, enabled: false }];
		expect(await ensureConnection('a')).toBeNull();
		expect(await runOn(MACHINE, 'true')).toBeNull();
		policy.machines = [{ ...MACHINE, target: 'replacement' }];
		expect(connectionFor('a')).toBeUndefined();
		expect(captured.client.sourceScope).toBe(connectionKey(MACHINE));
		policy.machines = [{ ...MACHINE, session: 'replacement' }];
		expect(connectionFor('a')).toBeUndefined();
		expect(ssh.spawned).toHaveLength(2);
	} finally {
		policy.machines = previous;
	}
});

describe('remoteImages', () => {
	beforeEach(async () => {
		(await import('./connections')).resetRemoteImageCache();
	});

	/** Answers the newest ssh with `lines`, after some login-profile noise. */
	function answer(lines: string[], code = 0) {
		const { child } = ssh.spawned[ssh.spawned.length - 1];
		child.stdout.emit(
			'data',
			Buffer.from(['Welcome!', ...lines.map((l) => `@@bordr ${l}`)].join('\n') + '\n')
		);
		child.emit('exit', code);
	}
	const command = (n: number) => ssh.spawned[n].args[ssh.spawned[n].args.length - 1];

	it('reads every picture in one call, typed by the real file, with each path quoted', async () => {
		const { remoteImages } = await import('./connections');
		const pending = remoteImages(MACHINE, ["D:\\work\\it's.png", '/s/key.png'], 1000);
		expect(ssh.spawned).toHaveLength(1);
		expect(command(0)).toContain('cygpath -u');
		expect(command(0)).toContain(`'1000' 'D:\\work\\it'\\''s.png' '-' '/s/key.png' '-'`);
		// The second is a link named .png to a key: its real extension is refused.
		answer(['+ 8:1 jpg iVBORw0KGgo=', '+ 300:1 pem LS0tLS1CRUdJTg==']);
		const found = await pending;
		expect(found.get("D:\\work\\it's.png")).toEqual({
			src: 'data:image/jpeg;base64,iVBORw0KGgo=',
			bytes: 8
		});
		expect(found.has('/s/key.png')).toBe(false);
	});

	it('trusts a picture for 30 s, then sends its fingerprint and keeps it when unchanged', async () => {
		vi.useFakeTimers();
		const { remoteImages } = await import('./connections');
		const first = remoteImages(MACHINE, ['/s/a.png'], 1000);
		answer(['+ 6:100 png AAAAAAAA']);
		expect((await first).get('/s/a.png')?.src).toBe('data:image/png;base64,AAAAAAAA');
		await remoteImages(MACHINE, ['/s/a.png'], 1000);
		expect(ssh.spawned).toHaveLength(1);
		// Too big for what the caller has room for: not given out.
		expect((await remoteImages(MACHINE, ['/s/a.png'], 5)).size).toBe(0);

		vi.advanceTimersByTime(31_000);
		const second = remoteImages(MACHINE, ['/s/a.png'], 1000);
		expect(command(1)).toContain(`'/s/a.png' '6:100'`);
		answer(['= 6:100']);
		expect((await second).get('/s/a.png')?.src).toBe('data:image/png;base64,AAAAAAAA');
	});

	it('shows the new picture when a file is written over under the same name', async () => {
		vi.useFakeTimers();
		const { remoteImages } = await import('./connections');
		const first = remoteImages(MACHINE, ['/s/shot.png'], 1000);
		answer(['+ 3:100 png AAAA']);
		await first;
		vi.advanceTimersByTime(31_000);
		const second = remoteImages(MACHINE, ['/s/shot.png'], 1000);
		answer(['+ 3:200 png BBBB']);
		expect((await second).get('/s/shot.png')?.src).toBe('data:image/png;base64,BBBB');
	});

	it('tries a missing picture again after a minute, not on every poll', async () => {
		vi.useFakeTimers();
		const { remoteImages } = await import('./connections');
		const first = remoteImages(MACHINE, ['/s/b.png'], 1000);
		answer(['-']);
		expect((await first).size).toBe(0);
		await remoteImages(MACHINE, ['/s/b.png'], 1000);
		expect(ssh.spawned).toHaveLength(1);
		vi.advanceTimersByTime(61_000);
		const again = remoteImages(MACHINE, ['/s/b.png'], 1000);
		expect(ssh.spawned).toHaveLength(2);
		answer(['+ 3:1 png AAAA']);
		expect((await again).size).toBe(1);
	});

	it('keeps what it knew when the machine does not answer', async () => {
		vi.useFakeTimers();
		const { remoteImages } = await import('./connections');
		const first = remoteImages(MACHINE, ['/s/c.png'], 1000);
		answer(['+ 3:1 png AAAA']);
		await first;
		vi.advanceTimersByTime(31_000);
		const second = remoteImages(MACHINE, ['/s/c.png'], 1000);
		answer([], 255);
		expect((await second).get('/s/c.png')?.src).toBe('data:image/png;base64,AAAA');
	});

	it('does not ask again on the next poll after no answer', async () => {
		vi.useFakeTimers();
		const { remoteImages } = await import('./connections');
		const first = remoteImages(MACHINE, ['/s/d.png'], 1000);
		answer([], 255);
		expect((await first).size).toBe(0);
		await remoteImages(MACHINE, ['/s/d.png'], 1000);
		expect(ssh.spawned).toHaveLength(1);
		vi.advanceTimersByTime(61_000);
		void remoteImages(MACHINE, ['/s/d.png'], 1000);
		expect(ssh.spawned).toHaveLength(2);
	});

	it('waits a minute from a failed refresh, still showing the picture', async () => {
		vi.useFakeTimers();
		const { remoteImages } = await import('./connections');
		const first = remoteImages(MACHINE, ['/s/i.png'], 1000);
		answer(['+ 3:1 png AAAA']);
		await first;
		vi.advanceTimersByTime(31_000);
		const refresh = remoteImages(MACHINE, ['/s/i.png'], 1000);
		// The wait runs from the failure, not from when the slow call was made.
		vi.advanceTimersByTime(15_000);
		answer([], 255);
		await refresh;
		// The refresh was given up on long before, so let the call itself finish.
		await vi.advanceTimersByTimeAsync(0);
		for (const passed of [31_000, 28_000]) {
			vi.advanceTimersByTime(passed);
			const shown = await remoteImages(MACHINE, ['/s/i.png'], 1000);
			expect(shown.get('/s/i.png')?.src).toBe('data:image/png;base64,AAAA');
			expect(ssh.spawned).toHaveLength(2);
		}
		// 61 s after the failure.
		vi.advanceTimersByTime(2_000);
		void remoteImages(MACHINE, ['/s/i.png'], 1000);
		expect(ssh.spawned).toHaveLength(3);
	});

	it('refuses base64 that lost its end, which no browser can draw', async () => {
		const { remoteImages } = await import('./connections');
		const cut = remoteImages(MACHINE, ['/s/j.png', '/s/k.png', '/s/l.png'], 1000);
		// One byte is `AA==`: whole, then short of one `=`, then with one too many.
		answer(['+ 1:1 png AA==', '+ 1:1 png AA=', '+ 0:1 png A===']);
		expect([...(await cut).keys()]).toEqual(['/s/j.png']);
	});

	it('refuses a picture whose bytes do not match its stated size', async () => {
		const { remoteImages } = await import('./connections');
		const cut = remoteImages(MACHINE, ['/s/e.png'], 1000);
		answer(['+ 9:1 png AAAA']);
		expect((await cut).size).toBe(0);
	});

	it('asks again on the next poll for a picture there was no room for', async () => {
		const { remoteImages } = await import('./connections');
		const first = remoteImages(MACHINE, ['/s/f.png', '/s/g.png'], 1000);
		answer(['+ 3:1 png AAAA', '~']);
		expect([...(await first).keys()]).toEqual(['/s/f.png']);
		const second = remoteImages(MACHINE, ['/s/f.png', '/s/g.png'], 1000);
		expect(command(1)).toContain(`'1000' '/s/g.png' '-'`);
		answer(['+ 3:1 png BBBB']);
		expect([...(await second).keys()]).toEqual(['/s/f.png', '/s/g.png']);
	});

	it('keeps showing the old picture while there is no room for the changed one', async () => {
		vi.useFakeTimers();
		const { remoteImages } = await import('./connections');
		const first = remoteImages(MACHINE, ['/s/h.png'], 1000);
		answer(['+ 3:1 png AAAA']);
		await first;
		vi.advanceTimersByTime(31_000);
		const second = remoteImages(MACHINE, ['/s/h.png'], 1000);
		answer(['~']);
		expect((await second).get('/s/h.png')?.src).toBe('data:image/png;base64,AAAA');
		const third = remoteImages(MACHINE, ['/s/h.png'], 1000);
		expect(ssh.spawned).toHaveLength(3);
		answer(['+ 3:2 png BBBB']);
		expect((await third).get('/s/h.png')?.src).toBe('data:image/png;base64,BBBB');
	});

	it('answers with what it has when a call is slow, and shows the rest on the next poll', async () => {
		vi.useFakeTimers();
		const { remoteImages } = await import('./connections');
		const first = remoteImages(MACHINE, ['/s/m.png'], 1000);
		answer(['+ 3:1 png AAAA']);
		await first;
		vi.advanceTimersByTime(31_000);
		const slow = remoteImages(MACHINE, ['/s/n.png', '/s/m.png'], 1000);
		await vi.advanceTimersByTimeAsync(1_500);
		expect([...(await slow).keys()]).toEqual(['/s/m.png']);

		await vi.advanceTimersByTimeAsync(10_000);
		answer(['+ 3:1 png BBBB', '= 3:1']);
		await vi.advanceTimersByTimeAsync(0);
		const next = await remoteImages(MACHINE, ['/s/n.png', '/s/m.png'], 1000);
		expect([...next.keys()]).toEqual(['/s/n.png', '/s/m.png']);
		expect(ssh.spawned).toHaveLength(2);
	});

	it('starts no second call while one is running, and waits no longer on it', async () => {
		vi.useFakeTimers();
		const { remoteImages } = await import('./connections');
		const first = remoteImages(MACHINE, ['/s/o.png'], 1000);
		await vi.advanceTimersByTimeAsync(1_500);
		expect((await first).size).toBe(0);
		// The same pane's next poll, and another pane's on the same machine.
		const second = remoteImages(MACHINE, ['/s/o.png'], 1000);
		const other = remoteImages(MACHINE, ['/s/p.png'], 1000);
		await vi.advanceTimersByTimeAsync(1_500);
		expect((await second).size).toBe(0);
		expect((await other).size).toBe(0);
		expect(ssh.spawned).toHaveLength(1);

		// One that finds it running still gets the picture if it lands in time.
		const third = remoteImages(MACHINE, ['/s/o.png'], 1000);
		answer(['+ 3:1 png AAAA']);
		expect((await third).size).toBe(1);
		// Finished, it is out of the way of the next call.
		const after = remoteImages(MACHINE, ['/s/p.png'], 1000);
		expect(ssh.spawned).toHaveLength(2);
		answer(['+ 3:1 png BBBB']);
		expect((await after).size).toBe(1);
	});

	it('returns the pictures of a prompt call without waiting', async () => {
		vi.useFakeTimers();
		const { remoteImages } = await import('./connections');
		const asked = Date.now();
		const pending = remoteImages(MACHINE, ['/s/q.png'], 1000);
		answer(['+ 3:1 png AAAA']);
		expect((await pending).size).toBe(1);
		expect(Date.now()).toBe(asked);
	});

	it('waits a minute after a call that could not even be started', async () => {
		vi.useFakeTimers();
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const { remoteImages } = await import('./connections');
			vi.mocked(spawn).mockImplementationOnce(() => {
				throw new Error('spawn E2BIG');
			});
			expect((await remoteImages(MACHINE, ['/s/r.png'], 1000)).size).toBe(0);
			expect(logged).toHaveBeenCalledOnce();
			vi.advanceTimersByTime(59_000);
			await remoteImages(MACHINE, ['/s/r.png'], 1000);
			expect(ssh.spawned).toHaveLength(0);
			vi.advanceTimersByTime(2_000);
			void remoteImages(MACHINE, ['/s/r.png'], 1000);
			expect(ssh.spawned).toHaveLength(1);
		} finally {
			logged.mockRestore();
		}
	});

	/** The script itself, run by this machine's shell; it needs GNU tools, as the far side does. */
	describe.skipIf(process.platform !== 'linux')('on the far side', { timeout: 20_000 }, () => {
		/** Runs the newest ssh's command, answers with what it printed, and returns that. */
		function runForReal(): string {
			const { args, child } = ssh.spawned[ssh.spawned.length - 1];
			const out = execFileSync('sh', ['-c', args[args.length - 1]], {
				// The login profile is this test's own, not that of whoever runs it.
				env: { ...process.env, HOME: base },
				maxBuffer: 64 * 1024 * 1024
			});
			child.stdout.emit('data', out);
			child.emit('exit', 0);
			return out.toString();
		}
		const profile = (text: string) => writeFileSync(join(base, '.bash_profile'), text);
		const dataUrl = (bytes: Buffer) => `data:image/png;base64,${bytes.toString('base64')}`;

		it('sends a large batch over several calls, newest first, until every picture is here', async () => {
			const { remoteImages } = await import('./connections');
			// Ends without a newline, which must not hide the first picture's line.
			profile(`printf 'Welcome!'`);
			// The fifth is as big as one picture may be, so it needs most of a call.
			const files = [900_000, 900_000, 900_000, 900_000, 2_000_000, 900_000].map((size, i) => {
				const bytes = Buffer.alloc(size, i + 1);
				const path = join(base, `${i}.png`);
				writeFileSync(path, bytes);
				return { path, bytes };
			});
			const paths = files.map((f) => f.path);
			const arrived: number[] = [];
			let found = new Map<string, { src: string }>();
			for (let poll = 0; poll < 3; poll++) {
				const pending = remoteImages(MACHINE, paths, 2_000_000);
				// 3 MB of pictures is 4 MB of base64: half of what core returns.
				expect(runForReal().length).toBeLessThan(4_100_000);
				found = await pending;
				expect([...found.keys()]).toEqual(paths.slice(0, found.size));
				arrived.push(found.size);
			}
			expect(arrived).toEqual([3, 5, 6]);
			for (const { path, bytes } of files)
				expect(found.get(path)?.src === dataUrl(bytes), path).toBe(true);
		});

		it('sends no more than it sized when a file is still being written', async () => {
			const { remoteImages } = await import('./connections');
			const path = join(base, 'growing.png');
			writeFileSync(path, Buffer.alloc(1000, 1));
			// The file grows as soon as its size has been taken.
			profile(`stat() { command stat "$@"; head -c 500000 /dev/zero >> '${path}'; }`);
			const pending = remoteImages(MACHINE, [path], 2_000_000);
			expect(runForReal().length).toBeLessThan(2000);
			expect((await pending).size).toBe(0);
		});

		it('takes the fingerprint from the file it sends, not from one moved into its place', async () => {
			const { remoteImages } = await import('./connections');
			const path = join(base, 'swapped.png');
			const old = Buffer.alloc(1000, 1);
			writeFileSync(path, old);
			writeFileSync(join(base, 'next'), Buffer.alloc(2000, 2));
			// The new file lands between the open and the look at what was opened.
			profile(
				`realpath() { case "$*" in */proc/*) mv '${base}/next' '${path}';; esac; command realpath "$@"; }`
			);
			const pending = remoteImages(MACHINE, [path], 2_000_000);
			expect(runForReal()).toContain('@@bordr + 1000:');
			expect((await pending).get(path)?.src).toBe(dataUrl(old));
		});

		it('tells apart two pictures of one size written in the same second', async () => {
			vi.useFakeTimers();
			const { remoteImages } = await import('./connections');
			const path = join(base, 'shot.png');
			const write = (fill: number, seconds: number) => {
				const bytes = Buffer.alloc(1000, fill);
				writeFileSync(path, bytes);
				utimesSync(path, seconds, seconds);
				return dataUrl(bytes);
			};
			const before = write(1, 1_700_000_000.1);
			const first = remoteImages(MACHINE, [path], 2_000_000);
			runForReal();
			expect((await first).get(path)?.src).toBe(before);
			const after = write(2, 1_700_000_000.8);
			vi.advanceTimersByTime(31_000);
			const second = remoteImages(MACHINE, [path], 2_000_000);
			runForReal();
			expect((await second).get(path)?.src).toBe(after);
			// Left alone, it is recognised and not sent again.
			vi.advanceTimersByTime(31_000);
			const third = remoteImages(MACHINE, [path], 2_000_000);
			expect(runForReal()).toContain('@@bordr = 1000:');
			expect((await third).get(path)?.src).toBe(after);
		});
	});
});
