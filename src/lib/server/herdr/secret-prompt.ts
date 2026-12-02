import { execFile } from 'node:child_process';
import { readlinkSync } from 'node:fs';

/**
 * Whether a terminal is asking for a password, so the phone keyboard can be
 * told the field is one (no suggestions, nothing learnt).
 *
 * sudo, ssh, passwd and `read -s` turn echo off but keep line mode; a shell's
 * line editor and every full-screen program turn both off. So "-echo" with
 * "icanon" is a password prompt and nothing else (checked on this host,
 * 2026-11-29).
 */
export function isSecretMode(sttyAll: string): boolean {
	const words = sttyAll.split(/[\s;]+/);
	return words.includes('-echo') && words.includes('icanon');
}

/**
 * The guess for a terminal whose settings can't be read (another machine):
 * the last line on screen ends like a password prompt.
 */
export function looksLikePasswordPrompt(screen: string): boolean {
	const last = screen.trimEnd().split('\n').pop() ?? '';
	return /\b(password|passphrase|passcode|pin)\b[^\n]{0,80}:\s*$/i.test(last);
}

/**
 * Reads the settings of the terminal whose program is `pid` (its stdin is the
 * terminal). null when that can't be done: not Linux, process gone, no pty.
 * `stty` is not a session leader, so opening the pty can't make it its
 * controlling terminal.
 */
export function ttyAsksSecret(pid: number, proc = '/proc'): Promise<boolean | null> {
	if (process.platform !== 'linux' || !Number.isInteger(pid) || pid <= 0)
		return Promise.resolve(null);
	let tty: string;
	try {
		tty = readlinkSync(`${proc}/${pid}/fd/0`);
	} catch {
		return Promise.resolve(null);
	}
	if (!/^\/dev\/pts\/\d+$/.test(tty)) return Promise.resolve(null);
	return new Promise((resolve) =>
		execFile('stty', ['-F', tty, '-a'], { timeout: 1000 }, (err, out) =>
			resolve(err ? null : isSecretMode(out))
		)
	);
}
