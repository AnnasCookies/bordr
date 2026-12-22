import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { POST } from '../../../routes/api/agents/[pane]/prompt/+server';
import { CoreClient } from './core';
import { promptAgent, SendNotConfirmedError } from './index';

vi.stubEnv('HERDR_SOCKET', '');
vi.stubEnv('HERDR_BACKEND', 'core');

const DIALOG = 'Do you want to proceed?\n❯ 1. Yes\n  2. No\n';

/** What has been typed, and what the terminal shows and reports once the command is in. */
let typed: string[];
let screenAfterText: string;
let blocked: boolean;
let enterFails: boolean;

beforeEach(() => {
	typed = [];
	screenAfterText = '';
	blocked = false;
	enterFails = false;
	vi.spyOn(CoreClient.prototype, 'machines').mockResolvedValue([]);
	vi.spyOn(CoreClient.prototype, 'isBlocked').mockImplementation(async () => blocked);
	vi.spyOn(CoreClient.prototype, 'request').mockImplementation(
		async <T>(method: string, params: Record<string, unknown> = {}) => {
			if (method === 'agent.read')
				return { read: { text: typed.length > 1 ? screenAfterText : '' } } as T;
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

it('withholds Enter while core reports the terminal blocked', async () => {
	blocked = true;
	await withheld(/Enter was not sent: the terminal is blocked/);
});

it('never hands the command back when the Enter itself fails', async () => {
	enterFails = true;
	await withheld(/Enter was not sent: .*timed out/);
});

it('answers the prompt route with 504 and says to press Enter there', async () => {
	blocked = true;
	const request = new Request('http://x', {
		method: 'POST',
		body: JSON.stringify({ text: '!ls' })
	});
	await expect(POST({ params: { pane: 't1' }, request } as never)).rejects.toMatchObject({
		status: 504,
		body: { message: expect.stringMatching(/press Enter there instead of sending again/) }
	});
});
