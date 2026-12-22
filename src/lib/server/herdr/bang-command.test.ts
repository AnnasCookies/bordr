import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { POST } from '../../../routes/api/agents/[pane]/prompt/+server';
import { CoreClient } from './core';
import { promptAgent, SendNotConfirmedError } from './index';

vi.stubEnv('HERDR_SOCKET', '');
vi.stubEnv('HERDR_BACKEND', 'core');

const DIALOG = 'Do you want to proceed?\n❯ 1. Yes\n  2. No\n';
const UNHIGHLIGHTED_MENU = [
	'Which one?',
	'  1. Alpha',
	'  2. Beta',
	'',
	'Enter to confirm · Esc to cancel'
].join('\n');
// pi 1.3.0 on hc 0.1.18, its start screen with a row of key hints.
const PI_START = [
	' ▀▀█  v1.3.0',
	' █▀ █ escape interrupt · ctrl+c/ctrl+d clear/exit · / commands · ! bash · ctrl+o more',
	' Press ctrl+o to show full startup help and loaded resources.',
	' Pi can explain its own features and look up its docs. Ask it how to use or extend Pi.',
	'────────────────────────────────────────',
	'────────────────────────────────────────',
	'~/.cache/bordr-probe',
	'$0.000 (sub) 0.0%/872k (auto)'
].join('\n');
const NUMBERED_REPLY = [
	'● Here is the plan:',
	'  1. Read the config',
	'  2. Fix the parser',
	'  3. Run the tests',
	'',
	'❯ '
].join('\n');

/** What has been typed, and what the terminal shows and reports once the command is in. */
let typed: string[];
let screenAfterText: string;
let status: { state: string; kind?: string };
let enterFails: boolean;
let readFails: boolean;

beforeEach(() => {
	typed = [];
	screenAfterText = '';
	status = { state: 'idle' };
	enterFails = false;
	readFails = false;
	vi.spyOn(CoreClient.prototype, 'machines').mockResolvedValue([]);
	// Stubbed beneath the blocked check, so the test runs its reading of the status.
	vi.spyOn(
		CoreClient.prototype as unknown as { terminal: () => Promise<unknown> },
		'terminal'
	).mockImplementation(async () => ({ status }));
	vi.spyOn(CoreClient.prototype, 'request').mockImplementation(
		async <T>(method: string, params: Record<string, unknown> = {}) => {
			if (method === 'agent.read' || method === 'pane.read') {
				const commandTyped = typed.length > 1;
				if (commandTyped && readFails)
					throw new Error('herdr-core request timed out: terminal.read');
				return { read: { text: commandTyped ? screenAfterText : '' } } as T;
			}
			if (method !== 'pane.send_text') throw new Error(`unexpected ${method}`);
			if (params.text === '\r' && enterFails)
				throw new Error('herdr-core request timed out: terminal.send');
			typed.push(String(params.text));
			return {} as T;
		}
	);
});

afterAll(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

const withheld = async (reason: RegExp) => {
	const failure = await promptAgent('t1', '!ls').then(
		() => null,
		(e: unknown) => e
	);
	expect(failure).toBeInstanceOf(SendNotConfirmedError);
	expect((failure as Error).message).toMatch(reason);
	expect(typed).toEqual(['!', 'ls']);
};

it('types the mode switch, the command and then Enter on its own', async () => {
	await promptAgent('t1', '!ls');
	expect(typed).toEqual(['!', 'ls', '\r']);
});

it('withholds Enter from a dialog that opened after the command was typed', async () => {
	screenAfterText = DIALOG;
	await withheld(/Enter was not sent: a dialog is open/);
});

it('withholds Enter from a menu with no readable highlight that core calls idle', async () => {
	screenAfterText = UNHIGHLIGHTED_MENU;
	await withheld(/Enter was not sent: a dialog is open/);
});

it.each([
	['pi’s start screen', PI_START],
	['a reply listing numbered steps', NUMBERED_REPLY]
])('sends Enter over %s', async (_, screen) => {
	screenAfterText = screen;
	await promptAgent('t1', '!ls');
	expect(typed).toEqual(['!', 'ls', '\r']);
});

it('withholds Enter when the screen cannot be read', async () => {
	readFails = true;
	await withheld(/Enter was not sent: .*terminal\.read/);
});

it('withholds Enter while core reports the terminal blocked', async () => {
	status = { state: 'blocked', kind: 'permission' };
	await withheld(/Enter was not sent: the terminal is blocked/);
});

it.each([
	{ name: 'a block that only asks for a sign-in', state: 'blocked', kind: 'auth' },
	{ name: 'an errored turn', state: 'error' }
])('sends Enter past $name', async (reported) => {
	status = reported;
	await promptAgent('t1', '!ls');
	expect(typed).toEqual(['!', 'ls', '\r']);
});

it('never hands the command back when the Enter itself fails', async () => {
	enterFails = true;
	await withheld(/Enter was not sent: .*timed out/);
});

it('answers the prompt route with 504 and says to press Enter there', async () => {
	status = { state: 'blocked', kind: 'permission' };
	const request = new Request('http://x', {
		method: 'POST',
		body: JSON.stringify({ text: '!ls' })
	});
	await expect(POST({ params: { pane: 't1' }, request } as never)).rejects.toMatchObject({
		status: 504,
		body: { message: expect.stringMatching(/press Enter there instead of sending again/) }
	});
});
