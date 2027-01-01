import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:net';
import {
	appendFileSync,
	chmodSync,
	closeSync,
	mkdtempSync,
	mkdirSync,
	openSync,
	readdirSync,
	readlinkSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	CoreClient,
	claudeRecordPid,
	claudeRemoteScript,
	claudeSessionId,
	OPEN_FILES_SCRIPT,
	openTranscript,
	remotePiSession,
	agentInFront,
	agentKind,
	agentStatus,
	placements,
	sendOnceSettled,
	translateEvent,
	viaLoginShell,
	type CoreTerminal
} from './core';
import { HerdrRequestError } from './client';
import {
	agentBehind,
	agyConversation,
	agyLogConversation,
	descendants,
	piSessionByStart,
	sessionForProcess,
	sessionFromLinks
} from './core-session';
import { judgeCompatibility } from './compat';

const claude = (over: Partial<CoreTerminal> = {}): CoreTerminal => ({
	address: 't1',
	state: 'live',
	turn: 3,
	reported: true,
	cwd: '/home/u',
	title: 'Fix it',
	foreground: { pid: 0, name: 'claude', argv: ['claude'], cwd: '/home/u/repo' },
	status: { app: 'claude-code', state: 'working' },
	labels: {},
	...over
});

describe('agentKind', () => {
	it("maps core's claude-code onto bordr's claude", () => {
		expect(agentKind(claude())).toBe('claude');
	});
	it('falls back to the foreground program when nothing reported', () => {
		expect(
			agentKind(
				claude({
					status: null,
					reported: false,
					foreground: { name: 'codex', argv: ['/usr/bin/codex'] }
				})
			)
		).toBe('codex');
	});
	it('leaves a plain shell without a kind', () => {
		expect(
			agentKind(
				claude({ status: null, reported: false, foreground: { name: 'bash', argv: ['bash'] } })
			)
		).toBe('');
	});
	it('knows an npm harness that reports nothing by the script node runs', () => {
		// As hc 0.1.15 showed copilot: no status, foreground name `node-MainThread`.
		const copilot = claude({
			status: null,
			reported: false,
			foreground: { name: 'node-MainThread', argv: ['node', '/home/u/.bun/bin/copilot'] }
		});
		expect(agentKind(copilot)).toBe('copilot');
		const script = claude({
			status: null,
			reported: false,
			foreground: { name: 'node-MainThread', argv: ['node', '/home/u/app/server.js'] }
		});
		expect(agentKind(script)).toBe('');
	});
	it("maps the app words agy and grok report (hc 0.1.18) onto bordr's names", () => {
		const node = { name: 'node-MainThread', argv: ['node', '/opt/x/index.js'] };
		expect(
			agentKind(claude({ status: { app: 'antigravity', state: 'idle' }, foreground: node }))
		).toBe('agy');
		expect(
			agentKind(claude({ status: { app: 'grok-build', state: 'idle' }, foreground: node }))
		).toBe('grok');
	});
});

describe('sendOnceSettled', () => {
	const starting = () =>
		new HerdrRequestError(
			'unavailable',
			'terminal.send: t1r is still starting: its output has not settled'
		);
	const noSleep = async () => {};

	it('sends again while the program is still starting, then succeeds', async () => {
		let calls = 0;
		const send = async () => {
			if (++calls < 3) throw starting();
			return 'sent';
		};
		expect(await sendOnceSettled(send, noSleep)).toBe('sent');
		expect(calls).toBe(3);
	});
	it('never retries any other refusal, even another `unavailable`', async () => {
		let calls = 0;
		const other = new HerdrRequestError('unavailable', 'terminal.send: input is pending recovery');
		await expect(
			sendOnceSettled(async () => {
				calls++;
				throw other;
			}, noSleep)
		).rejects.toBe(other);
		expect(calls).toBe(1);
		// The words alone are not enough: only core's own `unavailable` says nothing was typed.
		const lookalike = new HerdrRequestError('protocol_error', 'x is still starting');
		await expect(
			sendOnceSettled(async () => {
				calls++;
				throw lookalike;
			}, noSleep)
		).rejects.toBe(lookalike);
		expect(calls).toBe(2);
	});
	it('gives up after its last delay', async () => {
		let calls = 0;
		await expect(
			sendOnceSettled(
				async () => {
					calls++;
					throw starting();
				},
				noSleep,
				[1, 1]
			)
		).rejects.toThrow(/still starting/);
		expect(calls).toBe(3);
	});
});

describe('viaLoginShell', () => {
	const tricky = ['printf', '<%s>', '--no-daemon', 'two words', "it's", '$HOME', '*'];
	const home = mkdtempSync(join(tmpdir(), 'bordr-shell-'));
	afterAll(() => rmSync(home, { recursive: true, force: true }));

	for (const name of ['sh', 'bash', 'zsh', 'fish']) {
		// CI images carry sh and bash only; a shell that is not installed is skipped, not passed.
		const shell =
			process.platform === 'win32'
				? ''
				: spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
		it.skipIf(!shell)(`${name} hands the agent exactly its argv`, () => {
			const [file, ...args] = viaLoginShell(tricky, shell);
			// A scratch home: no profile or config of the person running the tests.
			const run = spawnSync(file, args, {
				encoding: 'utf8',
				env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home, TERM: 'dumb' }
			});
			expect(run.stdout).toBe("<--no-daemon><two words><it's><$HOME><*>");
		});
	}

	const bash =
		process.platform === 'win32'
			? ''
			: spawnSync('sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim();
	it.skipIf(!bash)('runs a shell function named after the agent, as a typed command would', () => {
		const profile = mkdtempSync(join(tmpdir(), 'bordr-shell-fn-'));
		try {
			writeFileSync(join(profile, '.bash_profile'), 'agentx() { printf "fn<%s>" "$@"; }\n');
			const [file, ...args] = viaLoginShell(['agentx', 'two words'], bash);
			const run = spawnSync(file, args, {
				encoding: 'utf8',
				env: { PATH: process.env.PATH, HOME: profile, TERM: 'dumb' }
			});
			expect(run.stdout).toBe('fn<two words>');
		} finally {
			rmSync(profile, { recursive: true, force: true });
		}
	});

	it('runs the agent directly with no shell or one it cannot pass argv through', () => {
		expect(viaLoginShell(['claude'], '')).toEqual(['claude']);
		expect(viaLoginShell(['claude'], '/usr/bin/nu')).toEqual(['claude']);
		expect(viaLoginShell(['claude'], 'bash')).toEqual(['claude']);
	});
});

describe('agentStatus', () => {
	it('treats error as needing a person', () => {
		expect(agentStatus(claude({ status: { app: 'claude-code', state: 'error' } }))).toBe('blocked');
	});
	it('is done until herdr.seen reaches the turn, then idle', () => {
		const done = { app: 'claude-code', state: 'done' };
		expect(agentStatus(claude({ status: done, turn: 4, labels: { 'herdr.seen': '3' } }))).toBe(
			'done'
		);
		expect(agentStatus(claude({ status: done, turn: 4, labels: { 'herdr.seen': '4' } }))).toBe(
			'idle'
		);
		// A missing label is not 0 (docs/labels.md): bordr's own read state decides.
		expect(agentStatus(claude({ status: done, turn: 0, labels: {} }))).toBe('done');
	});
});

describe('placements', () => {
	it('finds every terminal in a tab tree', () => {
		const map = placements([
			{
				id: 'sp1',
				tabs: [
					{
						id: 'tb1',
						root: {
							type: 'row',
							children: [
								{ content: { terminal: 't1' } },
								{ children: [{ content: { terminal: 't9' } }] }
							]
						}
					}
				]
			}
		]);
		expect(map.get('t1')).toEqual({ space: 'sp1', tab: 'tb1' });
		expect(map.get('t9')).toEqual({ space: 'sp1', tab: 'tb1' });
	});
});

describe('translateEvent', () => {
	it('turns a status note into the event push listens for', () => {
		expect(
			translateEvent('event', {
				seq: 1,
				type: 'status',
				terminal: 't7',
				data: { status: { state: 'blocked', kind: 'question' } }
			})
		).toEqual({
			event: 'pane.agent_status_changed',
			data: { type: 'pane.agent_status_changed', pane_id: 't7', agent_status: 'blocked' }
		});
	});
	it('skips other machines and heartbeats; a doc change is a layout change', () => {
		expect(translateEvent('event', { type: 'status', terminal: 'mac/t7', data: {} })).toBeNull();
		expect(translateEvent('heartbeat', { seq: 3 })).toBeNull();
		expect(translateEvent('event', { type: 'doc', data: { name: 'herdr-app' } })?.event).toBe(
			'layout.updated'
		);
	});
});

describe('judgeCompatibility on core', () => {
	it('accepts generation 1 and refuses another', () => {
		expect(judgeCompatibility({ backend: 'core', version: '0.1.17', generation: 1 })).toMatchObject(
			{
				level: 'ok',
				backend: 'core'
			}
		);
		expect(judgeCompatibility({ backend: 'core', generation: 2 }).level).toBe('incompatible');
	});
});

describe('agent behind the foreground', () => {
	// A fake /proc: shell 10 -> python3 wrapper 11 -> claude 12, and a plain shell 20.
	const proc = mkdtempSync(join(tmpdir(), 'bordr-proc-'));
	const task = (pid: number, children: number[], argv: string[]) => {
		mkdirSync(join(proc, String(pid), 'task', String(pid)), { recursive: true });
		writeFileSync(join(proc, String(pid), 'task', String(pid), 'children'), children.join(' '));
		writeFileSync(join(proc, String(pid), 'cmdline'), argv.join('\0') + '\0');
	};
	task(10, [11], ['/usr/bin/bash']);
	task(11, [12], ['python3', '/home/u/bin/launch-agent.py', 'claude']);
	task(12, [], ['/home/u/.local/bin/claude', '--resume', 'abc']);
	task(20, [], ['/usr/bin/bash']);
	// shell 30 -> wrapper 31 -> an npm-installed agent run by node, 32
	task(30, [31], ['/usr/bin/bash']);
	task(31, [32], ['/home/u/bin/wrap']);
	task(32, [], ['/usr/bin/node', '/usr/lib/node_modules/codex/bin/codex.js']);
	afterAll(() => rmSync(proc, { recursive: true, force: true }));
	const isAgent = (argv: string[]) => (argv[0]?.endsWith('/claude') ? 'claude' : '');

	it('finds the agent under a wrapper or a shell, nearest first', () => {
		expect(agentBehind(11, isAgent, 3, proc)).toMatchObject({ pid: 12, name: 'claude' });
		expect(agentBehind(10, isAgent, 3, proc)).toMatchObject({ pid: 12, name: 'claude' });
		expect(agentBehind(20, isAgent, 3, proc)).toBeNull();
		expect(agentBehind(10, isAgent, 1, proc)).toBeNull();
	});

	it("puts the agent in front, so kind and Claude's pid record follow it", () => {
		const shell = claude({
			status: null,
			reported: false,
			foreground: { pid: 10, name: 'bash', argv: ['/usr/bin/bash'], cwd: '/w' }
		});
		const behind = (pid: number, kindOf: (argv: string[]) => string) =>
			agentBehind(pid, kindOf, 3, proc);
		const fg = agentInFront(shell, behind);
		expect(fg).toMatchObject({ pid: 12, name: 'claude', cwd: '/w' });
		expect(agentKind({ ...shell, foreground: fg })).toBe('claude');
		// An agent already in front, or nothing behind a shell, is left as it is.
		const direct = claude({ foreground: { pid: 12, name: 'claude', argv: ['claude'] } });
		expect(agentInFront(direct, behind)).toBe(direct.foreground);
		const bare = claude({ status: null, foreground: { pid: 20, name: 'bash', argv: ['bash'] } });
		expect(agentInFront(bare, behind)).toBe(bare.foreground);
		// An agent run as `node …/codex.js` behind a wrapper, the form the foreground check knows.
		const wrapped = claude({ status: null, foreground: { pid: 30, name: 'bash', argv: ['bash'] } });
		expect(agentInFront(wrapped, behind)).toMatchObject({ pid: 32, name: 'codex' });
	});
});

describe('sessionForProcess', () => {
	const dir = mkdtempSync(join(tmpdir(), 'bordr-core-session-'));
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	describe('local Claude sessions', () => {
		const before = process.env.CLAUDE_CONFIG_DIR;
		const records = join(dir, 'sessions');
		const write = (pid: number, record: object) =>
			writeFileSync(join(records, `${pid}.json`), JSON.stringify(record));
		const find = (...argv: string[]) => sessionForProcess('claude', 4243, argv);

		beforeAll(() => {
			mkdirSync(records);
			process.env.CLAUDE_CONFIG_DIR = dir;
			write(4242, { pid: 4242, sessionId: 'previous' });
			writeFileSync(join(records, '49.json'), '{"kind":');
			write(50, { kind: 'interactive', jobId: '589dbc1f', sessionId: 'ordinary' });
			write(51, { kind: 'bg', jobId: '589dbc1f', sessionId: '' });
			write(52, { kind: 'bg', jobId: '589dbc1f', sessionId: 'new-session' });
			write(53, { kind: 'bg', jobId: 'aaaaaaaa', sessionId: 'first' });
			write(54, { kind: 'bg', jobId: 'aaaaaaaa', sessionId: 'second' });
		});
		afterAll(() => {
			if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
			else process.env.CLAUDE_CONFIG_DIR = before;
		});

		it('reads an ordinary Claude process by pid', () => {
			expect(sessionForProcess('claude', 4242, ['claude'])).toBe('previous');
			expect(find('claude')).toBe('');
		});

		it('finds the background session that `claude attach` is showing', () => {
			expect(find('/opt/claude', 'attach', '589dbc1f')).toBe('new-session');
			expect(find('claude', 'attach', 'new-session')).toBe('new-session');
			expect(find('node', '/opt/claude.js', 'attach', '589dbc1f')).toBe('new-session');
		});

		it('refuses ambiguous, partial or missing ids and unrelated arguments', () => {
			expect(find('claude', 'attach', 'aaaaaaaa')).toBe('');
			expect(find('claude', 'attach', '589d')).toBe('');
			expect(find('claude', 'attach')).toBe('');
			expect(find('claude', 'attach', 'ordinary')).toBe('');
			expect(find('claude', '--name', 'attach', '589dbc1f')).toBe('');
		});

		it('ignores stale records for a reused viewer pid even when lookup fails', () => {
			const viewer = (id: string) => sessionForProcess('claude', 4242, ['claude', 'attach', id]);
			expect(viewer('589dbc1f')).toBe('new-session');
			expect(viewer('aaaaaaaa')).toBe('');
		});
	});

	it.skipIf(process.platform !== 'linux')(
		"finds grok's session from the file its process holds open",
		async () => {
			const grokHome = join(dir, 'grok');
			const id = '01a1b2f9-b325-7f23-b50a-6bdcd8d4b303';
			const session = join(grokHome, 'sessions', '%2Fhome%2Fu%2Frepo', id);
			mkdirSync(session, { recursive: true });
			const held = openSync(join(session, 'events.jsonl'), 'a');
			const child = spawn('sleep', ['10'], { stdio: ['ignore', held, 'ignore'] });
			const previous = process.env.GROK_HOME;
			process.env.GROK_HOME = grokHome;
			try {
				expect(sessionForProcess('grok', child.pid ?? 0)).toBe(id);
				// Same process, wrong harness: nothing of copilot's is open.
				expect(sessionForProcess('copilot', child.pid ?? 0)).toBe('');
			} finally {
				process.env.GROK_HOME = previous;
				child.kill();
				closeSync(held);
			}
		}
	);

	it.skipIf(process.platform !== 'linux')(
		"finds copilot's session held by the CLI its node launcher started",
		async () => {
			const copilotHome = join(dir, 'copilot');
			const id = '981574c2-9fff-4f6b-8887-8329aa129576';
			mkdirSync(join(copilotHome, 'session-state', id), { recursive: true });
			const hold = join(copilotHome, 'session-state', id, 'inuse.1.hold');
			// `; true` keeps sh from exec-ing sleep, so the child holds the file, not sh.
			const launcher = spawn('sh', ['-c', 'sleep 10 3>>"$HOLD"; true'], {
				env: { ...process.env, HOLD: hold },
				stdio: 'ignore'
			});
			const previous = process.env.COPILOT_HOME;
			process.env.COPILOT_HOME = copilotHome;
			try {
				let found = '';
				// The child needs a moment to start and open the file.
				for (let i = 0; i < 40 && !found; i++) {
					found = sessionForProcess('copilot', launcher.pid ?? 0);
					if (!found) await new Promise((resolve) => setTimeout(resolve, 25));
				}
				expect(found).toBe(id);
			} finally {
				process.env.COPILOT_HOME = previous;
				launcher.kill();
			}
		}
	);

	it.skipIf(process.platform !== 'linux')(
		"finds codex's transcript held below it, as codex 0.179's app-server holds it",
		async () => {
			const codexHome = join(dir, 'codex');
			mkdirSync(join(codexHome, 'sessions'), { recursive: true });
			const rollout = join(codexHome, 'sessions', 'rollout-x.jsonl');
			const other = join(codexHome, 'sessions', 'rollout-y.jsonl');
			const previous = process.env.CODEX_HOME;
			process.env.CODEX_HOME = codexHome;
			const one = spawn('sh', ['-c', 'sh -c \'sleep 10 3>>"$ROLL"; true\'; true'], {
				env: { ...process.env, ROLL: rollout },
				stdio: 'ignore'
			});
			// Both in the background: dash opens a foreground command's redirect in
			// the shell itself, which would make the shell hold one of the files.
			const two = spawn('sh', ['-c', 'sleep 10 3>>"$A" & sleep 10 3>>"$B" & wait'], {
				env: { ...process.env, A: rollout, B: other },
				stdio: 'ignore'
			});
			try {
				let found = '';
				for (let i = 0; i < 40 && !found; i++) {
					found = sessionForProcess('codex', one.pid ?? 0);
					if (!found) await new Promise((resolve) => setTimeout(resolve, 25));
				}
				expect(found).toBe(rollout);
				// Two below one shell: either could be another session's. Each child
				// opens its file only after it starts, so wait until both hold one.
				const held = () =>
					new Set(
						descendants(two.pid ?? 0).flatMap((pid) => {
							try {
								return readdirSync(`/proc/${pid}/fd`).map((fd) =>
									readlinkSync(`/proc/${pid}/fd/${fd}`)
								);
							} catch {
								return [];
							}
						})
					);
				for (let i = 0; i < 200 && !(held().has(rollout) && held().has(other)); i++)
					await new Promise((resolve) => setTimeout(resolve, 25));
				expect([held().has(rollout), held().has(other)]).toEqual([true, true]);
				expect(sessionForProcess('codex', two.pid ?? 0)).toBe('');
			} finally {
				process.env.CODEX_HOME = previous;
				one.kill();
				two.kill();
			}
		}
	);

	it.skipIf(process.platform !== 'linux')(
		'finds nothing for a process with no session open',
		async () => {
			const child = spawn('sleep', ['10'], { stdio: 'ignore' });
			try {
				for (const kind of ['grok', 'copilot', 'agy'])
					expect(sessionForProcess(kind, child.pid ?? 0)).toBe('');
			} finally {
				child.kill();
			}
		}
	);
});

describe('sessionFromLinks', () => {
	const id = '59f90346-bba9-40e5-8351-10216b963406';
	const never = () => {
		throw new Error('only agy reads a log');
	};
	it("takes grok's id from the session folder it holds, under its own home only", () => {
		const links = [
			'/dev/pts/3',
			'/home/u/.grok/logs/unified.jsonl',
			`/home/other/.grok/sessions/x/${id}/events.jsonl`,
			`/home/u/.grok/sessions/%2Fhome%2Fu%2Frepo/${id}/events.jsonl`
		];
		expect(sessionFromLinks('grok', links, '/home/u/.grok', never)).toBe(id);
		expect(sessionFromLinks('grok', links.slice(0, 3), '/home/u/.grok', never)).toBe('');
	});
	it("takes copilot's id from its in-use hold file", () => {
		const links = [
			'/home/u/.copilot/session-store.db',
			`/home/u/.copilot/session-state/${id}/inuse.1918481.hold`
		];
		expect(sessionFromLinks('copilot', links, '/home/u/.copilot', never)).toBe(id);
		expect(
			sessionFromLinks(
				'copilot',
				['/home/u/.copilot/session-state/../../etc/inuse.1.hold'],
				'/home/u/.copilot',
				never
			)
		).toBe('');
	});
	it("reads agy's conversation from the log on its stdout", () => {
		const log = '/home/u/.gemini/antigravity-cli/log/cli-20261106_222559.log';
		const asked: string[] = [];
		const read = (path: string) => (asked.push(path), id);
		expect(sessionFromLinks('agy', ['/dev/pts/1', log], '/home/u/.gemini', read)).toBe(id);
		expect(asked).toEqual([log]);
		expect(sessionFromLinks('agy', ['/tmp/other.log'], '/home/u/.gemini', read)).toBe('');
	});
});

describe("agy's log", () => {
	const a = '95f42ca7-26e4-4655-a1a2-f3d32dd26d40';
	const b = '456c5fda-986e-478f-bd3d-cb9800b1b931';
	const other = 'e5b7bb48-1fb1-4522-a578-6344c4280b3d';
	it('takes the last conversation created or streamed, not ones it searched', () => {
		const log = [
			`W1106 22:26:00 extract_searchable_content.go:160] oversized step: conversation=${other} step=87`,
			`I1106 22:26:09 server.go:1242] Created conversation ${a} (backend=BACKEND_TYPE_UNSPECIFIED)`,
			`I1106 22:26:09 server.go:3369] GetConversationDetail: found conversation ${other} (active=true)`,
			`I1106 22:26:09 conversation_manager.go:1068] Streaming conversation ${a}`
		].join('\n');
		expect(agyConversation(log)).toBe(a);
		expect(
			agyConversation(`${log}\nI1106 conversation_manager.go:1068] Streaming conversation ${b}`)
		).toBe(b);
		expect(agyConversation('no conversation yet')).toBe('');
	});
	it('reads only what was added since, keeping a line cut mid-write', () => {
		const dir = mkdtempSync(join(tmpdir(), 'bordr-agy-'));
		try {
			const path = join(dir, 'cli.log');
			writeFileSync(path, 'I1106 startup\n');
			expect(agyLogConversation(path)).toBe('');
			appendFileSync(path, `I1106 Created conversation ${a}\nI1106 Streaming conv`);
			expect(agyLogConversation(path)).toBe(a);
			appendFileSync(path, `ersation ${b}\n`);
			expect(agyLogConversation(path)).toBe(b);
			// A log replaced by a shorter one is read from the start again.
			writeFileSync(path, `I1106 Created conversation ${other}\n`);
			expect(agyLogConversation(path)).toBe(other);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('piSessionByStart', () => {
	const root = mkdtempSync(join(tmpdir(), 'bordr-pi-'));
	afterAll(() => rmSync(root, { recursive: true, force: true }));
	const stamp = (ms: number) => new Date(ms).toISOString().replace(/:/g, '-').replace('.', '-');
	it('takes the first session pi stamped after the process started', () => {
		const dir = join(root, '--home-u-repo--');
		mkdirSync(dir);
		const soon = Date.now() + 60_000;
		for (const name of [
			`${stamp(Date.parse('2000-01-01T00:00:00Z'))}_old.jsonl`,
			`${stamp(soon + 5_000)}_later.jsonl`,
			`${stamp(soon)}_mine.jsonl`,
			`${stamp(soon)}_mine.jsonl.ctxc.jsonl`
		])
			writeFileSync(join(dir, name), '');
		expect(piSessionByStart(process.pid, root, '/home/u/repo')).toBe(
			join(dir, `${stamp(soon)}_mine.jsonl`)
		);
	});
});

describe('remote session text', () => {
	it("finds pi's session from its machine's home, folder and start clock", () => {
		// btime 1000 s + 500 ticks (5 s) = started at 1_005_000 ms since the epoch
		const started = new Date(1_005_000 + 2_000).toISOString().replace(/:/g, '-').replace('.', '-');
		const text = ['/home/u', '/home/u/repo', '1000 500', `${started}_mine.jsonl`, 'notes.txt'].join(
			'\n'
		);
		expect(remotePiSession(text)).toBe(
			`/home/u/.pi/agent/sessions/--home-u-repo--/${started}_mine.jsonl`
		);
		expect(remotePiSession('ls: cannot access')).toBe('');
	});

	it("reads Claude Code's pid record from another machine", () => {
		expect(claudeSessionId('{"pid":7,"sessionId":"abc"}')).toBe('abc');
		expect(claudeSessionId('cat: no such file')).toBe('');
	});
	it("picks the open transcript under that machine's own home", () => {
		const listing = [
			'/home/u',
			'/dev/pts/3',
			'/home/u/.codex/sessions/2026/11/04/rollout-x.jsonl',
			'/home/other/.codex/sessions/2026/11/04/rollout-y.jsonl'
		].join('\n');
		expect(openTranscript('codex', listing)).toBe(
			'/home/u/.codex/sessions/2026/11/04/rollout-x.jsonl'
		);
		expect(openTranscript('codex', '/dev/null')).toBe('');
		expect(openTranscript('claude', listing)).toBe('');
	});

	it('takes a transcript held below the process only when it is the only one', () => {
		const mine = '/home/u/.codex/sessions/2026/12/22/rollout-a.jsonl';
		const other = '/home/u/.codex/sessions/2026/12/22/rollout-b.jsonl';
		expect(openTranscript('codex', ['/home/u', '/dev/pts/1', '--', mine].join('\n'))).toBe(mine);
		expect(openTranscript('codex', ['/home/u', mine, '--', other].join('\n'))).toBe(mine);
		expect(openTranscript('codex', ['/home/u', '--', mine, other].join('\n'))).toBe('');
		expect(openTranscript('codex', ['/home/u', '--', mine, mine].join('\n'))).toBe(mine);
		// A sub-agent's file opening beside the one already found does not lose it.
		expect(openTranscript('codex', ['/home/u', '--', mine, other].join('\n'), mine)).toBe(mine);
		expect(openTranscript('codex', ['/home/u', '--', other].join('\n'), mine)).toBe(other);
	});

	it.skipIf(process.platform !== 'linux')(
		'lists what runs below a process, as the remote session lookup reads it',
		async () => {
			const home = mkdtempSync(join(tmpdir(), 'bordr-open-files-'));
			const sessions = join(home, '.codex', 'sessions');
			mkdirSync(sessions, { recursive: true });
			const rollout = join(sessions, 'rollout-x.jsonl');
			// Two levels down, as codex's app-server sits below its TUI.
			const shell = spawn('sh', ['-c', 'sh -c \'sleep 10 3>>"$ROLL"; true\'; true'], {
				env: { ...process.env, ROLL: rollout },
				stdio: 'ignore'
			});
			try {
				let found = '';
				for (let i = 0; i < 40 && !found; i++) {
					const listing = spawnSync('sh', ['-c', OPEN_FILES_SCRIPT(shell.pid ?? 0)], {
						env: { ...process.env, HOME: home },
						encoding: 'utf8'
					}).stdout;
					found = openTranscript('codex', listing);
					if (!found) await new Promise((resolve) => setTimeout(resolve, 25));
				}
				expect(found).toBe(rollout);
			} finally {
				shell.kill();
				rmSync(home, { recursive: true, force: true });
			}
		}
	);
});

describe('CoreClient over a socket', () => {
	const dir = mkdtempSync(join(tmpdir(), 'bordr-core-'));
	const path = join(dir, 'core.sock');
	let server: Server;
	const terminals: CoreTerminal[] = [
		claude({ address: 't1', labels: { where: 'bordr / work' } }),
		claude({
			address: 't2',
			status: null,
			reported: false,
			parent: 't1',
			foreground: { name: 'bash', argv: ['bash'] }
		}),
		claude({
			address: 't3',
			status: null,
			reported: false,
			foreground: { name: 'bash', argv: ['bash'] }
		}),
		claude({
			address: 'mac/t1',
			status: null,
			reported: false,
			foreground: { name: 'bash', argv: ['bash'] }
		}),
		claude({
			address: 'mac/t2',
			parent: 'mac/t1',
			foreground: { pid: 4242, name: 'claude', argv: ['claude'] }
		}),
		// codex 0.179 with its app-server makes its own /proc root-owned, so core reports no foreground.
		{
			address: 'mac/t3',
			pid: 777,
			state: 'live',
			status: { app: 'codex', state: 'blocked', kind: 'question' },
			reported: true
		}
	];
	/** What that machine's /proc shows below the codex terminal's shell. */
	const MAC_CODEX = ['/home/u', '/dev/pts/4', '--', '/home/u/.codex/sessions/r.jsonl'].join('\n');
	const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
	/** What `terminal.get` reports for a terminal asked about by name. */
	const states: Record<string, string> = {
		asking: 'blocked',
		failed: 'error',
		busy: 'working',
		'mac/asking': 'blocked',
		login: 'blocked',
		'mac/login': 'blocked'
	};
	/** Why a blocked terminal is blocked, where the program said. */
	const kinds: Record<string, string> = { asking: 'question', login: 'auth', 'mac/login': 'auth' };
	const doc = {
		spaces: [
			{
				id: 'sp1',
				name: '',
				folder: '/home/u/repo',
				tabs: [{ id: 'tb1', name: 'work', root: { content: { terminal: 't1' } } }]
			}
		]
	};

	beforeAll(async () => {
		server = createServer((socket) => {
			let buffer = '';
			socket.on('data', (chunk) => {
				buffer += chunk.toString();
				let nl: number;
				while ((nl = buffer.indexOf('\n')) !== -1) {
					const msg = JSON.parse(buffer.slice(0, nl));
					buffer = buffer.slice(nl + 1);
					calls.push({ method: msg.method, params: msg.params ?? {} });
					const result =
						msg.method === 'terminal.list'
							? { terminals }
							: msg.method === 'doc.get'
								? { value: doc, version: 1 }
								: msg.method === 'terminal.get'
									? {
											terminal: {
												address: msg.params.terminal,
												labels: { 'herdr.seen': '1' },
												...(states[msg.params.terminal]
													? {
															status: {
																app: 'claude-code',
																state: states[msg.params.terminal],
																kind: kinds[msg.params.terminal] ?? null
															}
														}
													: {})
											}
										}
									: msg.method === 'terminal.label'
										? {}
										: msg.method === 'terminal.run'
											? { address: msg.params.on ? 'mac/t9' : 't9' }
											: msg.method === 'terminal.put'
												? { path: '/remote/a.png', bytes: 1 }
												: msg.method === 'machine.exec' &&
													  String(msg.params.argv).includes('/proc/777/fd')
													? { code: 0, stdout: Buffer.from(MAC_CODEX).toString('base64') }
													: msg.method === 'hello'
														? { generation: 1, version: '0.1.17', core: { name: 'box' } }
														: undefined;
					if (msg.method === 'terminal.send') {
						// Core types past a block only when told to.
						const { terminal, force } = msg.params;
						socket.write(
							JSON.stringify(
								force
									? { jsonrpc: '2.0', id: msg.id, result: { turn: 1 } }
									: {
											jsonrpc: '2.0',
											id: msg.id,
											error: {
												code: -32000,
												message: `${terminal} is blocked (${kinds[terminal] ?? 'question'})`,
												data: { kind: 'blocked' }
											}
										}
							) + '\n'
						);
						continue;
					}
					socket.write(
						JSON.stringify(
							result
								? { jsonrpc: '2.0', id: msg.id, result }
								: {
										jsonrpc: '2.0',
										id: msg.id,
										error: { code: -32601, message: 'nope', data: { kind: 'unknown_method' } }
									}
						) + '\n'
					);
				}
			});
		});
		await new Promise<void>((resolve) => server.listen(path, resolve));
	});
	afterAll(() => {
		server.close();
		rmSync(dir, { recursive: true, force: true });
	});

	it('calls a terminal blocked when it is asking or has failed, here or on a linked machine', async () => {
		const local = new CoreClient(path);
		expect(await local.isBlocked('asking')).toBe(true);
		// `error` needs a person as much as `blocked` does, as everywhere else.
		expect(await local.isBlocked('failed')).toBe(true);
		expect(await local.isBlocked('busy')).toBe(false);
		expect(await local.isBlocked('t1')).toBe(false);
		// A linked machine's terminal is asked for under that machine's name.
		expect(await new CoreClient(path, undefined, 'scope', 'mac').isBlocked('asking')).toBe(true);
		expect(calls.at(-1)).toMatchObject({
			method: 'terminal.get',
			params: { terminal: 'mac/asking' }
		});
	});

	it('lists local agents with their space and tab, leaving other machines out', async () => {
		const { agents } = await new CoreClient(path).request<{ agents: Record<string, unknown>[] }>(
			'agent.list'
		);
		expect(agents).toHaveLength(1);
		expect(agents[0]).toMatchObject({
			pane_id: 't1',
			agent: 'claude',
			agent_status: 'working',
			workspace_id: 'sp1',
			tab_id: 'tb1',
			foreground_cwd: '/home/u/repo',
			state_change_seq: 3
		});
	});

	it('files a helper with its parent and an unplaced shell under Other', async () => {
		const client = new CoreClient(path);
		const { panes } = await client.request<{ panes: Record<string, unknown>[] }>('pane.list');
		expect(panes.map((p) => [p.pane_id, p.tab_id])).toEqual([
			['t1', 'tb1'],
			['t2', 'tb1'],
			['t3', 'core-other:1']
		]);
		const { workspaces } = await client.request<{ workspaces: Record<string, unknown>[] }>(
			'workspace.list'
		);
		// An unnamed space is called what herdr-app shows (`where`), not its stale folder.
		expect(workspaces.map((w) => w.label)).toEqual(['bordr', 'Other']);
	});

	it("turns core's refusal to type into a blocked agent into the TUI's agent_blocked", async () => {
		await expect(
			new CoreClient(path).request('agent.prompt', { target: 't1', text: 'yes' })
		).rejects.toMatchObject({ code: 'agent_blocked' });
	});

	/** The bug: a lapsed sign-in refused the `/login` that ends it ("t5 is blocked (auth)"). */
	it('sends past a block that is only asking for a sign-in, here or on a linked machine', async () => {
		for (const [client, terminal] of [
			[new CoreClient(path), 'login'],
			[new CoreClient(path, undefined, 'scope', 'mac'), 'mac/login']
		] as const) {
			calls.length = 0;
			await client.request('agent.prompt', { target: 'login', text: '/login' });
			const sends = calls.filter((c) => c.method === 'terminal.send').map((c) => c.params);
			// Asked plainly first, so core's own check still runs.
			expect(sends).toEqual([
				{ terminal, text: '/login' },
				{ terminal, text: '/login', force: true }
			]);
		}
	});

	it('never forces a send past a question or a permission', async () => {
		calls.length = 0;
		const refused = new CoreClient(path).request('agent.prompt', { target: 'asking', text: 'yes' });
		await expect(refused).rejects.toMatchObject({ code: 'agent_blocked' });
		await expect(refused).rejects.toThrow('blocked (question)');
		expect(calls.filter((c) => c.method === 'terminal.send')).toHaveLength(1);
	});

	/** Seen 2026-12-23: a codex 0.179 on another machine, run with its app-server, showed only its screen. */
	it('finds a remote codex session below a terminal whose foreground core cannot read', async () => {
		const client = new CoreClient(path, undefined, 'scope', 'mac');
		const { panes } = await client.request<{ panes: Record<string, unknown>[] }>('pane.list');
		expect(panes.find((p) => p.pane_id === 't3')?.agent_session).toEqual({
			value: '/home/u/.codex/sessions/r.jsonl'
		});
	});

	it("serves another machine's terminals by their own ids, asking that machine's doc", async () => {
		calls.length = 0;
		const client = new CoreClient(path, undefined, 'scope', 'mac');
		const { panes } = await client.request<{ panes: Record<string, unknown>[] }>('pane.list');
		expect(panes.map((p) => [p.pane_id, p.agent])).toEqual([
			['t1', ''],
			['t2', 'claude'],
			['t3', 'codex']
		]);
		expect(calls.find((c) => c.method === 'doc.get')?.params).toMatchObject({ on: 'mac' });
		// The session is looked up on that machine, through core.
		expect(calls.some((c) => c.method === 'machine.exec' && c.params.on === 'mac')).toBe(true);
		calls.length = 0;
		await client.request('pane.send_keys', { pane_id: 't2', keys: ['enter'] }).catch(() => {});
		expect(calls[0]).toMatchObject({ method: 'terminal.keys', params: { terminal: 'mac/t2' } });
		// A file for that terminal is put on ITS machine, not left on this one.
		calls.length = 0;
		expect(
			await client.request('pane.put_file', { pane_id: 't2', name: 'a.png', data: 'AA==' })
		).toEqual({ path: '/remote/a.png' });
		expect(calls[0]).toMatchObject({
			method: 'terminal.put',
			params: { terminal: 'mac/t2', name: 'a.png', data: 'AA==' }
		});
	});

	it("marks another machine's terminal seen on that machine, only ever raising it", async () => {
		const client = new CoreClient(path, undefined, 'scope', 'mac');
		calls.length = 0;
		await client.markSeen('t2', 1);
		expect(calls.some((c) => c.method === 'terminal.label')).toBe(false);
		await client.markSeen('t2', 4);
		expect(calls.find((c) => c.method === 'terminal.label')?.params).toEqual({
			terminal: 'mac/t2',
			labels: { 'herdr.seen': '4' }
		});
	});

	it('creates a shell tab in the requested space on the selected machine', async () => {
		for (const machine of ['', 'mac']) {
			const client = new CoreClient(path, undefined, '', machine);
			calls.length = 0;
			await expect(client.request('tab.create', { workspace_id: 'sp1' })).resolves.toEqual({
				root_pane: { pane_id: 't9' }
			});
			expect(calls.filter((c) => c.method === 'terminal.run').map((c) => c.params)).toEqual([
				{
					...(machine ? { on: machine } : {}),
					cwd: machine ? '/home/u' : '/home/u/repo',
					no_parent: true,
					labels: { 'herdr.space': 'sp1', 'herdr.seen': '0' }
				}
			]);
			await expect(client.request('tab.create', { workspace_id: 'missing' })).rejects.toThrow();
			await expect(
				client.request('tab.create', { workspace_id: 'sp1', pane_id: 't404' })
			).rejects.toThrow(/Pane no longer available/);
			expect(calls.filter((c) => c.method === 'terminal.run')).toHaveLength(1);
		}
	});

	/** Run `tab.create` with extra terminals listed, and return what was run for it. */
	async function createdWith(extra: CoreTerminal[], params: Record<string, unknown>) {
		terminals.push(...extra);
		try {
			calls.length = 0;
			await new CoreClient(path).request('tab.create', params);
			return calls.find((c) => c.method === 'terminal.run')?.params;
		} finally {
			terminals.splice(terminals.length - extra.length, extra.length);
		}
	}

	it('opens the shell in the folder of the pane asked for, not the first in the space', async () => {
		const second = claude({
			address: 't5',
			parent: 't1',
			foreground: { name: 'bash', argv: ['bash'], cwd: '/home/u/second' }
		});
		expect(await createdWith([second], { workspace_id: 'sp1', pane_id: 't5' })).toMatchObject({
			cwd: '/home/u/second',
			labels: { 'herdr.space': 'sp1' }
		});
	});

	it('gives a shell opened from an unplaced pane under Other a space of its own', async () => {
		const run = await createdWith([], { workspace_id: 'core-other', pane_id: 't3' });
		expect((run?.labels as Record<string, string>)['herdr.space']).toMatch(/^sp[0-9a-f]{32}$/);
	});

	it('stays with the space an unplaced pane was already started for', async () => {
		const started = claude({ address: 't6', labels: { 'herdr.space': 'sp1' } });
		expect(
			await createdWith([started], { workspace_id: 'core-other', pane_id: 't6' })
		).toMatchObject({ labels: { 'herdr.space': 'sp1' } });
	});

	it('starts codex without its daemon, so its work stays in the terminal', async () => {
		const client = new CoreClient(path);
		calls.length = 0;
		// No shell: the agent's own argv, unwrapped.
		expect(await client.startAgent('codex', '/home/u/repo', [], '')).toBe('t9');
		expect(await client.startAgent('codex', '/home/u/repo', ['--no-daemon'], '')).toBe('t9');
		await client.startAgent('claude', '/home/u/repo', [], '');
		expect(calls.filter((c) => c.method === 'terminal.run').map((c) => c.params.argv)).toEqual([
			['codex', '--no-daemon'],
			['codex', '--no-daemon'],
			['claude']
		]);
	});

	it('labels a started agent with a space, so herdr-app shows it', async () => {
		const client = new CoreClient(path);
		calls.length = 0;
		await client.startAgent('claude', '/home/u/repo', [], '');
		await client.startAgent('claude', '/home/u/elsewhere', [], '');
		const [open, fresh] = calls.filter((c) => c.method === 'terminal.run');
		// The space already on that folder, else a new id Herdr makes a space for.
		expect(open.params.labels).toEqual({ 'herdr.seen': '0', 'herdr.space': 'sp1' });
		expect((fresh.params.labels as Record<string, string>)['herdr.space']).toMatch(
			/^sp[0-9a-f]{32}$/
		);
	});

	it('puts a started agent where a terminal in that folder is now, and two quick starts together', async () => {
		const client = new CoreClient(path);
		const made = doc.spaces[0].folder;
		doc.spaces[0].folder = '/home/u/old'; // where the space was made, since left
		try {
			calls.length = 0;
			await client.startAgent('claude', '/home/u/repo', [], '');
			await client.startAgent('claude', '/home/u/new', [], '');
			await client.startAgent('claude', '/home/u/new', [], '');
			const spaces = calls
				.filter((c) => c.method === 'terminal.run')
				.map((c) => (c.params.labels as Record<string, string>)['herdr.space']);
			expect(spaces[0]).toBe('sp1');
			expect(spaces[1]).toMatch(/^sp[0-9a-f]{32}$/);
			expect(spaces[2]).toBe(spaces[1]);
		} finally {
			doc.spaces[0].folder = made;
		}
	});

	it("starts an agent through the user's login shell, as a TUI pane would", async () => {
		const client = new CoreClient(path);
		calls.length = 0;
		await client.startAgent('omp', '/home/u/repo', ['--cwd', '/home/u/repo'], '/usr/bin/fish');
		expect(calls.find((c) => c.method === 'terminal.run')?.params.argv).toEqual([
			'/usr/bin/fish',
			'-l',
			'-i',
			'-c',
			'exec $argv',
			'omp',
			'--cwd',
			'/home/u/repo'
		]);
	});

	it('answers ping as core and refuses what core cannot do', async () => {
		const client = new CoreClient(path);
		expect(await client.request('ping')).toMatchObject({ backend: 'core', generation: 1 });
		await expect(client.request('pane.read', { pane_id: 'mac/t1' })).rejects.toThrow(/no terminal/);
		await expect(client.request('pane.split', { pane_id: 't1' })).rejects.toThrow(
			/not available on herdr-core/
		);
	});
});

describe('finding a Claude session on another machine', () => {
	const run = (home: string, script: string, path = '/usr/bin:/bin') =>
		spawnSync('sh', ['-c', script], {
			encoding: 'utf8',
			env: { HOME: home, PATH: path }
		});

	function machine(records: Record<number, string>, children?: number[]) {
		const home = mkdtempSync(join(tmpdir(), 'bordr-claude-remote-'));
		mkdirSync(join(home, '.claude/sessions'), { recursive: true });
		for (const [pid, id] of Object.entries(records))
			writeFileSync(
				join(home, '.claude/sessions', `${pid}.json`),
				JSON.stringify({ pid: Number(pid), sessionId: id })
			);
		const bin = join(home, 'bin');
		mkdirSync(bin);
		// Stands in for the process walk; Windows ends its lines with \r\n.
		if (children) {
			writeFileSync(
				join(bin, 'powershell.exe'),
				`#!/bin/sh\nprintf '${children.map((c) => `${c}\\r\\n`).join('')}'\n`
			);
			chmodSync(join(bin, 'powershell.exe'), 0o755);
		}
		return { home, path: `${bin}:/usr/bin:/bin` };
	}

	it('reads the record under the foreground pid, as on Linux', () => {
		const { home, path } = machine({ 100: 'linux' });
		const out = run(home, claudeRemoteScript(100), path);
		expect(claudeSessionId(out.stdout)).toBe('linux');
		rmSync(home, { recursive: true });
	});

	it('finds it under a child of the shell, as on Windows, nearest first', () => {
		const { home, path } = machine({ 8404: 'windows', 9999: 'nested' }, [7777, 8404, 9999]);
		const out = run(home, claudeRemoteScript(12240), path);
		expect(claudeSessionId(out.stdout)).toBe('windows');
		expect(claudeRecordPid(out.stdout)).toBe(8404);
		rmSync(home, { recursive: true });
	});

	it('tries the pid found last time before walking, and walks again once it has gone', () => {
		const { home, path } = machine({ 8404: 'old' }, [5555]);
		// The stand-in would find nothing at 5555, so this answer came from `last`.
		expect(claudeSessionId(run(home, claudeRemoteScript(12240, 8404), path).stdout)).toBe('old');
		rmSync(join(home, '.claude/sessions/8404.json'));
		writeFileSync(
			join(home, '.claude/sessions/5555.json'),
			JSON.stringify({ pid: 5555, sessionId: 'new' })
		);
		expect(claudeSessionId(run(home, claudeRemoteScript(12240, 8404), path).stdout)).toBe('new');
		rmSync(home, { recursive: true });
	});

	it('fails quietly where there is no record and no powershell', () => {
		const { home, path } = machine({});
		const out = run(home, claudeRemoteScript(100), path);
		expect(out.status).toBe(1);
		expect(out.stdout).toBe('');
		rmSync(home, { recursive: true });
	});

	it('sends plain text: a raw carriage return does not survive the trip to Windows', () => {
		expect(claudeRemoteScript(12240, 8404)).not.toContain('\r');
	});

	it('takes only a real pid back out of a record', () => {
		expect(claudeRecordPid('{"pid":8404}')).toBe(8404);
		expect(claudeRecordPid('{"pid":"1; rm -rf ~"}')).toBeUndefined();
		expect(claudeRecordPid('{"pid":-1}')).toBeUndefined();
		expect(claudeRecordPid('nope')).toBeUndefined();
	});
});
