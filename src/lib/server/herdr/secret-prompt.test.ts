import { describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { isSecretMode, looksLikePasswordPrompt, ttyAsksSecret } from './secret-prompt';

// Trimmed `stty -a` lines as seen on this host (2026-11-29).
const PASSWORD =
	'speed 38400 baud; rows 24; columns 80; line = 0;\n-ignbrk brkint icrnl isig icanon iexten -echo echoe echok';
const SHELL =
	'speed 38400 baud; rows 24;\n-ignbrk brkint icrnl isig -icanon iexten -echo echoe echok';
const COOKED =
	'speed 38400 baud; rows 24;\n-ignbrk brkint icrnl isig icanon iexten echo echoe echok';

describe('isSecretMode', () => {
	it('is a password prompt only with echo off and line mode on', () => {
		expect(isSecretMode(PASSWORD)).toBe(true);
		expect(isSecretMode(SHELL)).toBe(false); // readline and full-screen programs
		expect(isSecretMode(COOKED)).toBe(false); // a plain `cat`
	});
});

describe('looksLikePasswordPrompt', () => {
	it('matches the usual prompts on the last line', () => {
		for (const line of [
			'[sudo] password for user: ',
			"user@box's password:",
			"Enter passphrase for key '/home/user/.ssh/id_ed25519': ",
			'Password:',
			'Enter PIN for token:'
		])
			expect(looksLikePasswordPrompt(`build ok\n${line}\n\n`)).toBe(true);
	});

	it('ignores a prompt that has scrolled up, and words that only mention it', () => {
		expect(looksLikePasswordPrompt('Password:\nok\nuser@box ~ $ ')).toBe(false);
		expect(looksLikePasswordPrompt('reset your password at the link')).toBe(false);
		expect(looksLikePasswordPrompt('spinning: 3')).toBe(false);
	});
});

const python =
	process.platform === 'linux'
		? spawnSync('sh', ['-c', 'command -v python3'], { encoding: 'utf8' }).stdout.trim()
		: '';

describe.skipIf(!python)('ttyAsksSecret on a real pty', () => {
	/** A shell in a pty running `script`; resolves with its pid once it is waiting. */
	function inPty(script: string) {
		const child = spawn(
			python,
			[
				'-I',
				'-c',
				[
					'import os, pty, sys, time',
					'pid, fd = pty.fork()',
					'if pid == 0:',
					`    os.execvp("bash", ["bash", "--norc", "--noprofile", "-c", ${JSON.stringify(script)}])`,
					'print(pid, flush=True)',
					'sys.stdin.read()',
					'os.kill(pid, 9)'
				].join('\n')
			],
			{ stdio: ['pipe', 'pipe', 'inherit'] }
		);
		const pid = new Promise<number>((resolve) =>
			child.stdout.once('data', (chunk) => resolve(Number(String(chunk).trim())))
		);
		return { pid, end: () => child.stdin.end() };
	}

	it('sees `read -s` as a password prompt and a plain read as not', async () => {
		for (const [script, expected] of [
			['read -s -p "Password: " x', true],
			['read x', false]
		] as const) {
			const run = inPty(script);
			try {
				const pid = await run.pid;
				// The shell needs a moment to reach `read`; wait for it, up to 3s.
				let asks = await ttyAsksSecret(pid);
				for (let i = 0; i < 30 && asks !== expected; i++) {
					await new Promise((r) => setTimeout(r, 100));
					asks = await ttyAsksSecret(pid);
				}
				expect(asks).toBe(expected);
			} finally {
				run.end();
			}
		}
	});

	it('gives null for a process that is gone', async () => {
		expect(await ttyAsksSecret(2 ** 22 + 7)).toBe(null);
	});
});
