import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parsePicker } from '#lib/server/picker.js';
import { pickerIdentity } from '#lib/picker-shortcut.js';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The answer route against three real dialects, with herdr doubled: the
 * screens are what `agent.read --source visible` returned live on
 * 2026-09-07, trimmed to the dialog.
 */
const herdr = vi.hoisted(() => ({
	screens: [] as string[],
	sent: [] as string[][],
	readVisible: vi.fn(async () => herdr.screens.shift() ?? ''),
	rawAgent: vi.fn(async () => null as null | { agent: string }),
	// The route sends through sendKeys now, which resolves the pane's machine
	// before it ever reaches a client.
	sendKeys: vi.fn(async (_pane: string, keys: string[]) => {
		herdr.sent.push(keys);
	}),
	sendText: vi.fn(async (_pane: string, text: string) => {
		herdr.sent.push([`text:${text}`]);
	}),
	promptAgent: vi.fn(async (_pane: string, text: string) => {
		herdr.sent.push([`prompt:${text}`]);
	}),
	// The wait itself is tested in herdr/wait-until.test.ts. Here it returns at
	// once unless a test has it look at the screen, as its polls would.
	settleAfterAnswer: vi.fn<
		(
			pane: string,
			budgetMs: number,
			scope?: string,
			moved?: () => Promise<boolean>
		) => Promise<void>
	>(async () => {})
}));
vi.mock('#lib/server/herdr/index.js', () => herdr);

/**
 * A codex transcript whose newest record is an unanswered question. Only the
 * codex tests reach these: every other test's pane has no agent record, so
 * the route never looks for a transcript.
 */
const CODEX_ASK = {
	question: 'Where will you test Sera?',
	options: ['Existing staging site', 'Local preview']
};
/**
 * Whether the 1 MB window still holds the question. codex parks a question
 * and keeps working, so it can fall out of the window while it waits; the
 * question lines from further back (`readQuestionLines`) always hold it.
 */
const transcript = vi.hoisted(() => ({ windowHasAsk: true, furtherReads: 0 }));
vi.mock('#lib/server/transcript/index.js', () => ({
	adapterFor: () => ({
		parse: (text: string) =>
			text === 'further' || transcript.windowHasAsk
				? [{ role: 'assistant', text: '', ask: CODEX_ASK }]
				: [{ role: 'assistant', text: 'Still checking.' }]
	})
}));
vi.mock('#lib/server/transcript/resolve.js', () => ({
	resolveLocalTranscript: async () => '/tmp/codex-session.jsonl'
}));
vi.mock('#lib/server/transcript/tail.js', () => ({
	readTranscriptTail: async () => ({ text: 'window' }),
	readQuestionLines: async () => {
		transcript.furtherReads++;
		return 'further';
	},
	DEFAULT_TAIL_BYTES: 1
}));

const DIALOG = [
	' Which colour?',
	'❯ 1. Red',
	'     Choose red.',
	'  2. Green',
	'     Choose green.',
	'  3. Blue',
	'     Choose blue.',
	' Enter to select · ↑/↓ to navigate · n to add notes · Esc to cancel'
].join('\n');
const DIALOG_ON_2 = DIALOG.replace('❯ 1. Red', '  1. Red').replace('  2. Green', '❯ 2. Green');
const OMP_NERD_DIALOG = [
	'│ Pick a colour. │',
	'│   Red       │',
	'│    Green     │',
	'│    Blue      │',
	'│ Enter select · n note · ↑/↓ move · Esc cancel'
].join('\n');
const PROMPT = '❯ \n';

async function answer(index: number) {
	const { POST } = await import('./+server');
	const request = new Request('http://bordr.test/api/agents/w1:p1/answer', {
		method: 'POST',
		body: JSON.stringify({ index })
	});
	const response = await POST({ params: { pane: 'w1:p1' }, request } as never);
	return (await response.json()) as { chose: string; outcome: string };
}

async function post(body: Record<string, unknown>) {
	const { POST } = await import('./+server');
	const request = new Request('http://bordr.test/api/agents/w1:p1/answer', {
		method: 'POST',
		body: JSON.stringify(body)
	});
	const response = await POST({ params: { pane: 'w1:p1' }, request } as never);
	return (await response.json()) as { chose: string; outcome: string };
}

beforeEach(() => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	herdr.screens.length = 0;
	herdr.sent.length = 0;
	herdr.rawAgent.mockResolvedValue(null);
	herdr.promptAgent.mockImplementation(async (_pane: string, text: string) => {
		herdr.sent.push([`prompt:${text}`]);
	});
});

describe('answer route: dialects', () => {
	it('Claude style: selects and confirms in one key sequence', async () => {
		herdr.screens.push(DIALOG, PROMPT);
		const result = await answer(2);
		expect(herdr.sent).toEqual([['down', 'enter']]);
		expect(result).toMatchObject({ chose: 'Green', outcome: 'accepted' });
	});

	/** pi ignores digits: use its arrows and Enter without a trial keystroke. */
	it('pi style: navigates and confirms once', async () => {
		herdr.screens.push(DIALOG, PROMPT);
		const result = await answer(2);
		expect(herdr.sent).toEqual([['down', 'enter']]);
		expect(result).toMatchObject({ chose: 'Green', outcome: 'accepted' });
	});

	it('a delayed radio redraw stays unknown, without another Enter', async () => {
		herdr.screens.push(DIALOG, DIALOG_ON_2, PROMPT);
		const result = await answer(2);
		expect(herdr.sent).toEqual([['down', 'enter']]);
		expect(result.outcome).toBe('unknown');
		expect(herdr.screens).toHaveLength(1);
	});

	it('does not answer a second plain question with identical wording', async () => {
		herdr.screens.push(DIALOG, DIALOG, PROMPT);
		const result = await answer(2);
		expect(herdr.sent).toEqual([['down', 'enter']]);
		expect(result.outcome).toBe('unknown');
		expect(herdr.screens).toHaveLength(1);
	});

	it('uses a digit once when no highlight can be observed', async () => {
		herdr.screens.push(DIALOG.replace('❯', ' '), PROMPT);
		expect((await answer(2)).outcome).toBe('accepted');
		expect(herdr.sent).toEqual([['2']]);
	});

	it('OMP nerd-symbol ask: navigates with arrows and Enter', async () => {
		herdr.screens.push(OMP_NERD_DIALOG, PROMPT);
		const result = await answer(2);
		expect(herdr.sent).toEqual([['down', 'enter']]);
		expect(result).toMatchObject({ chose: 'Green', outcome: 'accepted' });
	});

	it('refuses an unparsed OMP ask instead of guessing from transcript options', async () => {
		herdr.screens.push('clipped OMP dialog');
		herdr.rawAgent.mockResolvedValue({ agent: 'omp' });
		await expect(answer(2)).rejects.toMatchObject({ status: 409 });
		expect(herdr.sent).toEqual([]);
	});

	it('never sends more keys once a different dialog has replaced the first', async () => {
		const other = DIALOG.replace('Which colour?', 'Which size?').replace('Green', 'Large');
		herdr.screens.push(DIALOG, other);
		const result = await answer(2);
		expect(herdr.sent).toEqual([['down', 'enter']]);
		expect(result.outcome).toBe('unknown');
	});
});

it('refuses malformed answer input before reading or driving a pane', async () => {
	herdr.readVisible.mockClear();
	for (const body of [null, [], { index: -1 }, { index: 1.5 }, { index: 1, submit: 'yes' }])
		await expect(post(body as never)).rejects.toMatchObject({ status: 400 });
	const { POST } = await import('./+server');
	await expect(
		POST({
			params: { pane: 'w1:p1' },
			request: new Request('http://fixture', { method: 'POST', body: 'not JSON' })
		} as never)
	).rejects.toMatchObject({ status: 400 });
	expect(herdr.readVisible).not.toHaveBeenCalled();
	expect(herdr.sent).toEqual([]);
});

it('refuses queued notification answers for a different question before sending keys', async () => {
	const old = DIALOG.replace('Which colour?', 'Old question?');
	herdr.screens.push(DIALOG);
	const dialogHash = createHash('sha256')
		.update(pickerIdentity(parsePicker(old)))
		.digest('hex');
	await expect(post({ index: 1, dialogHash })).rejects.toMatchObject({ status: 409 });
	expect(herdr.sent).toEqual([]);
});

it('accepts a bound notification and refuses malformed fingerprints before reading the pane', async () => {
	herdr.screens.push(DIALOG, PROMPT);
	const dialogHash = createHash('sha256')
		.update(pickerIdentity(parsePicker(DIALOG)))
		.digest('hex');
	expect(await post({ index: 2, dialogHash })).toMatchObject({
		chose: 'Green',
		outcome: 'accepted'
	});
	herdr.readVisible.mockClear();
	await expect(post({ index: 1, dialogHash: 'invalid' })).rejects.toMatchObject({ status: 400 });
	expect(herdr.readVisible).not.toHaveBeenCalled();
});

const preview = (subject: string) =>
	[
		'Apply this change?',
		'❯ 1. Yes'.padEnd(34) + '┌──────────────────────┐',
		'  2. No'.padEnd(34) + `│ ${subject.padEnd(20)} │`,
		' '.repeat(34) + '└──────────────────────┘',
		'Enter to select · ↑/↓ to navigate · Esc to cancel'
	].join('\n');

it('refuses a stale preview even when the replacement question has identical labels', async () => {
	herdr.screens.push(preview('subject B'));
	await expect(
		post({ index: 1, dialog: pickerIdentity(parsePicker(preview('subject A'))) })
	).rejects.toMatchObject({ status: 409 });
	expect(herdr.sent).toEqual([]);
});

it.each(['subject A', 'subject B'])(
	'confirms a preview once without pressing Enter into successor %s',
	async (subject) => {
		herdr.screens.push(preview('subject A'), preview(subject));
		const result = await answer(1);
		expect(herdr.sent).toEqual([['enter']]);
		expect(result.outcome).toBe('unknown');
	}
);

describe('answer route: write-in rows', () => {
	/** pi's ask extension (rpiv-ask-user-question): its last row takes text. */
	const WRITE_IN_DIALOG = [
		' Which colours?',
		'❯ 1. Red',
		'  2. Green',
		'  3. Type something.',
		' Enter to select · ↑/↓ to navigate · n to add notes · Esc to cancel'
	].join('\n');

	it('reaches the row with arrows alone, types the answer, then confirms it', async () => {
		herdr.screens.push(WRITE_IN_DIALOG, PROMPT);
		const result = await post({ index: 3, text: 'Purple' });
		expect(herdr.sent).toEqual([['down', 'down'], ['text:Purple'], ['enter']]);
		expect(result).toMatchObject({ chose: 'Purple', outcome: 'accepted' });
	});

	/** The reported defect: a digit, then arrows and Enter, confirmed an empty field. */
	it('never confirms a write-in row without text', async () => {
		// Each request reads the screen afresh.
		herdr.screens.push(WRITE_IN_DIALOG, WRITE_IN_DIALOG);
		await expect(post({ index: 3 })).rejects.toMatchObject({ status: 400 });
		await expect(post({ index: 3, text: '   ' })).rejects.toMatchObject({ status: 400 });
		expect(herdr.sent).toEqual([]);
	});

	/** The trace is for timings: it must be safe to hand to someone else. */
	it('traces how an answer went, never what was typed or what an error said', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'bordr-trace-'));
		const file = join(dir, 'trace.jsonl');
		vi.stubEnv('BORDR_TRACE', file);
		try {
			herdr.screens.push(WRITE_IN_DIALOG, PROMPT, DIALOG);
			await post({ index: 3, text: 'typed-sentinel' });
			herdr.sendKeys.mockRejectedValueOnce(new Error('failure-sentinel'));
			await expect(answer(2)).rejects.toThrow('failure-sentinel');

			const written = readFileSync(file, 'utf8');
			const lines = written
				.trim()
				.split('\n')
				.map((line) => JSON.parse(line));
			expect(lines).toMatchObject([
				{ event: 'answer', status: 200, outcome: 'accepted' },
				{ event: 'answer', status: 500 }
			]);
			expect(written).not.toContain('typed-sentinel');
			expect(written).not.toContain('failure-sentinel');
		} finally {
			vi.unstubAllEnvs();
			rmSync(dir, { recursive: true });
		}
	});

	it('refuses control characters in the typed answer', async () => {
		herdr.screens.push(WRITE_IN_DIALOG);
		await expect(post({ index: 3, text: 'red[2J' })).rejects.toMatchObject({ status: 400 });
		expect(herdr.sent).toEqual([]);
	});
});

/**
 * codex 0.155's `request_user_input_async`. Shapes from codex's own render
 * snapshots, with the key names it prints on Linux.
 */
const CODEX_COLLAPSED = [
	'• Explored the deploy config.',
	'',
	'  ? 1 question · 45s',
	'    alt + ↑ to answer',
	'',
	'› Ask Codex to do anything'
].join('\n');
const CODEX_OPENED = [
	'  Where will you test Sera?',
	'',
	'  › 1. Existing staging site',
	'    2. Local preview',
	'    3. Other (write an answer)',
	'',
	'  enter submit   ctrl + ] skip',
	'  alt + ↓ main prompt'
].join('\n');
const CODEX_IDLE = '› Ask Codex to do anything';

describe('answer route: codex questions', () => {
	beforeEach(() => {
		herdr.rawAgent.mockResolvedValue({
			agent: 'codex',
			agent_session: { value: 'session-1' }
		} as never);
		transcript.windowHasAsk = true;
		transcript.furtherReads = 0;
	});

	/** Reported 2026-12-23: 3.4 MB of tool output after the question, and "no picker on screen". */
	it('answers a parked question the transcript window no longer holds', async () => {
		transcript.windowHasAsk = false;
		const collapsed = CODEX_COLLAPSED.replace('alt + ↑', 'shift + ←');
		herdr.screens.push(collapsed, collapsed, CODEX_OPENED, CODEX_IDLE);
		const result = await answer(2);
		expect(herdr.sent).toEqual([['shift+left'], ['down', 'enter']]);
		expect(result).toMatchObject({ chose: 'Local preview', outcome: 'accepted' });
	});

	it('looks no further back than the window when nothing on screen is parked', async () => {
		transcript.windowHasAsk = false;
		herdr.screens.push(CODEX_IDLE, CODEX_IDLE);
		await expect(answer(2)).rejects.toMatchObject({ status: 409 });
		expect(transcript.furtherReads).toBe(0);
		expect(herdr.sent).toEqual([]);
	});

	it('refuses an opened question that ends the same way but is not the whole question asked', async () => {
		const before = CODEX_ASK.question;
		CODEX_ASK.question = 'The staging deploy failed. Where will you test Sera?';
		try {
			herdr.screens.push(CODEX_COLLAPSED, CODEX_COLLAPSED, CODEX_OPENED);
			await expect(answer(2)).rejects.toMatchObject({ status: 409 });
			expect(herdr.sent).toEqual([['alt+up']]);
		} finally {
			CODEX_ASK.question = before;
		}
	});

	it('answers a question too long for one row, which the opened dialog wraps', async () => {
		const question =
			'Where will you test Sera? The staging site needs a deploy first, and the local preview ' +
			'runs from the main worktree, so pick the one whose build you will actually look at.';
		const opened = CODEX_OPENED.replace(
			'  Where will you test Sera?',
			'  Where will you test Sera? The staging site needs a deploy first, and the local preview\n' +
				'  runs from the main worktree, so pick the one whose build you will actually look at.'
		);
		const before = CODEX_ASK.question;
		CODEX_ASK.question = question;
		try {
			herdr.screens.push(CODEX_COLLAPSED, CODEX_COLLAPSED, opened, CODEX_IDLE);
			const result = await answer(2);
			expect(herdr.sent).toEqual([['alt+up'], ['down', 'enter']]);
			expect(result.outcome).toBe('accepted');
		} finally {
			CODEX_ASK.question = before;
		}
	});

	it('opens a collapsed question and answers it with its digit, not a typed prompt', async () => {
		// herdr refuses a typed prompt while the question waits (seen 2026-09-19),
		// so the answer must go through the question itself.
		herdr.screens.push(CODEX_COLLAPSED, CODEX_COLLAPSED, CODEX_OPENED, CODEX_IDLE);
		const result = await answer(2);
		expect(herdr.sent).toEqual([['alt+up'], ['down', 'enter']]);
		expect(result).toMatchObject({ chose: 'Local preview', outcome: 'accepted' });
	});

	it('answers the Codex 0.177.4 dialog with a trailing Other row', async () => {
		const collapsed = '  ? 1 question\n    shift+← to answer';
		const opened = CODEX_OPENED.replace('Other (write an answer)', 'Other').replace(
			'enter submit   ctrl + ] skip\n  alt + ↓ main prompt',
			'enter submit   ^] skip   shift+→ main prompt'
		);
		herdr.screens.push(collapsed, collapsed, opened, CODEX_IDLE);
		expect(await answer(2)).toMatchObject({ chose: 'Local preview', outcome: 'accepted' });
		expect(herdr.sent).toEqual([['shift+left'], ['down', 'enter']]);
	});

	it('refuses an unrelated extra choice before Other', async () => {
		const opened = CODEX_OPENED.replace(
			'3. Other (write an answer)',
			'3. Production\n    4. Other'
		);
		herdr.screens.push(CODEX_COLLAPSED, CODEX_COLLAPSED, opened);
		await expect(answer(2)).rejects.toMatchObject({ status: 409 });
		expect(herdr.sent).toEqual([['alt+up']]);
	});

	it('still types the answer when nothing on screen is waiting to be opened', async () => {
		herdr.screens.push(CODEX_IDLE, CODEX_IDLE);
		const result = await answer(2);
		expect(herdr.sent).toEqual([['prompt:Local preview']]);
		expect(result.chose).toBe('Local preview');
	});

	it('reports a question herdr will not take typed input for as a conflict, not a crash', async () => {
		herdr.screens.push(CODEX_IDLE, CODEX_IDLE);
		herdr.promptAgent.mockRejectedValueOnce(
			Object.assign(new Error('agent w1:p1 is blocked and requires interactive input'), {
				code: 'agent_blocked'
			})
		);
		await expect(answer(2)).rejects.toMatchObject({ status: 409 });
	});

	it('sends nothing more when the opened question cannot be read', async () => {
		herdr.screens.push(CODEX_COLLAPSED, CODEX_COLLAPSED, 'unreadable', 'unreadable', 'unreadable');
		await expect(answer(2)).rejects.toMatchObject({ status: 409 });
		expect(herdr.sent).toEqual([['alt+up']]);
	});

	it('finds a long option that wrapped onto a second row by its first line', async () => {
		const wrapped = CODEX_OPENED.replace(
			'    2. Local preview',
			'    2. Local preview on this machine,\n       served from the main worktree'
		);
		CODEX_ASK.options[1] = 'Local preview on this machine, served from the main worktree';
		try {
			herdr.screens.push(CODEX_COLLAPSED, CODEX_COLLAPSED, wrapped, CODEX_IDLE);
			const result = await answer(2);
			expect(herdr.sent).toEqual([['alt+up'], ['down', 'enter']]);
			expect(result.outcome).toBe('accepted');
		} finally {
			CODEX_ASK.options[1] = 'Local preview';
		}
	});

	it('refuses a different opened question even when every offered label is unchanged', async () => {
		const other = CODEX_OPENED.replace('Where will you test Sera?', 'When will you test Sera?');
		herdr.screens.push(CODEX_COLLAPSED, CODEX_COLLAPSED, other);
		await expect(answer(2)).rejects.toMatchObject({ status: 409 });
		expect(herdr.sent).toEqual([['alt+up']]);
	});

	it('refuses when the opened question does not offer the chosen answer', async () => {
		const other = CODEX_OPENED.replace('Local preview', 'Production');
		herdr.screens.push(CODEX_COLLAPSED, CODEX_COLLAPSED, other);
		await expect(answer(2)).rejects.toMatchObject({ status: 409 });
		expect(herdr.sent).toEqual([['alt+up']]);
	});
});

describe('answer route: a set of questions', () => {
	// Claude Code's AskUserQuestion with two questions, as drawn live on 2026-11-04.
	const ask = (marks: [string, string], question: string, a: string, b: string) =>
		[
			`←  ${marks[0]} Fruit  ${marks[1]} Drink  ✔ Submit  →`,
			'',
			question,
			'',
			`❯ 1. ${a}`,
			`     Choose ${a}.`,
			`  2. ${b}`,
			`     Choose ${b}.`,
			'  3. Type something.',
			'─'.repeat(40),
			'  4. Chat about this',
			'',
			'Enter to select · Tab/Arrow keys to navigate · Esc to cancel'
		].join('\n');
	const FRUIT = ask(['☐', '☐'], 'Pick a fruit', 'Apple', 'Banana');
	const DRINK = ask(['☒', '☐'], 'Pick a drink', 'Tea', 'Coffee');

	it('confirms an answer when the next question in the set shows with its tab ticked', async () => {
		herdr.screens.push(FRUIT, DRINK);
		const result = await answer(1);
		expect(herdr.sent).toEqual([['enter']]);
		expect(result).toMatchObject({ chose: 'Apple', outcome: 'accepted' });
	});

	it('stays unconfirmed when the same set shows with nothing newly ticked', async () => {
		herdr.screens.push(FRUIT, ask(['☐', '☐'], 'Pick a drink', 'Tea', 'Coffee'));
		expect((await answer(1)).outcome).toBe('unknown');
	});

	it('stays unconfirmed when something other than the set replaces it', async () => {
		herdr.screens.push(FRUIT, DIALOG);
		const result = await answer(1);
		expect(herdr.sent).toEqual([['enter']]);
		expect(result.outcome).toBe('unknown');
	});

	it('confirms the last answer when the review of three pushes the strip out of the context', async () => {
		const third = [
			'←  ☒ Fruit  ☒ Drink  ☐ Snack  ✔ Submit  →',
			'',
			'Pick a snack',
			'',
			'❯ 1. Crisps',
			'     Choose Crisps.',
			'  2. Nuts',
			'     Choose Nuts.',
			'  3. Type something.',
			'─'.repeat(40),
			'  4. Chat about this',
			'',
			'Enter to select · Tab/Arrow keys to navigate · Esc to cancel'
		].join('\n');
		// The review stage in the shape picker.test.ts captured off a real pane.
		const review = [
			'─'.repeat(40),
			'←  ☒ Fruit  ☒ Drink  ☒ Snack  ✔ Submit  →',
			'',
			'Review your answers',
			'',
			' ● Pick a fruit',
			'   → Apple',
			' ● Pick a drink',
			'   → Tea',
			' ● Pick a snack',
			'   → Crisps',
			'',
			'Ready to submit your answers?',
			'',
			'❯ 1. Submit answers',
			'  2. Cancel'
		].join('\n');
		// The premise: six lines of answers leave no room for the strip.
		expect(parsePicker(review)?.context.join('\n')).not.toContain('☒');
		herdr.screens.push(third, review);
		expect(await answer(1)).toMatchObject({ chose: 'Crisps', outcome: 'accepted' });
	});

	it.each([
		['a todo line above a plain question', (mark: string) => ` ${mark} Build\n${DIALOG}`],
		['a framed line with no Submit tab', (mark: string) => `←  ${mark} Build  →\n\n${DIALOG}`]
	])('does not take %s, ticked between the two reads, for a tab strip', async (_, screen) => {
		herdr.screens.push(screen('☐'), screen('☒'));
		const result = await answer(1);
		expect(herdr.sent).toEqual([['enter']]);
		expect(result.outcome).toBe('unknown');
	});
});

describe('answer route: what the wait is shown', () => {
	/** Have the wait look at the screen `times` times, and keep whether it had moved on. */
	const watch = (times: number) => {
		const seen: boolean[] = [];
		herdr.settleAfterAnswer.mockImplementationOnce(async (_pane, _budgetMs, _scope, moved) => {
			for (let poll = 0; poll < times; poll++) seen.push(await moved!());
		});
		return seen;
	};
	const budget = () => herdr.settleAfterAnswer.mock.calls.at(-1)?.[1];

	it('tells a moved highlight from the question going away, and sends its keys once', async () => {
		herdr.screens.push(DIALOG, DIALOG_ON_2, PROMPT, PROMPT);
		const seen = watch(2);
		const result = await answer(2);
		expect(seen).toEqual([false, true]);
		expect(herdr.sent).toEqual([['down', 'enter']]);
		expect(budget()).toBe(2_000);
		expect(result.outcome).toBe('accepted');
	});

	it('takes a redrawn context for the same question, as when a preview follows the highlight', async () => {
		const about = (detail: string, dialog: string) => ` ${detail}\n${dialog}`;
		const [first, moved] = [
			about('Preview of Red', DIALOG),
			about('Preview of Green', DIALOG_ON_2)
		];
		// The premise: the dialog's identity does change with what is drawn above it.
		expect(pickerIdentity(parsePicker(first))).not.toBe(pickerIdentity(parsePicker(moved)));
		herdr.screens.push(first, moved, PROMPT, PROMPT);
		const seen = watch(2);
		const result = await answer(2);
		expect(seen).toEqual([false, true]);
		expect(result.outcome).toBe('accepted');
	});

	it('sees a different question as a change', async () => {
		herdr.screens.push(DIALOG, DIALOG.replace('Which colour?', 'Which shade?'), PROMPT);
		const seen = watch(1);
		await answer(1);
		expect(seen).toEqual([true]);
	});

	it('sees the tick asked for as a change, on the short budget a checkbox keeps', async () => {
		const sounds = (ding: string, at: 1 | 2) =>
			[
				'Pick sounds:',
				'',
				`${at === 1 ? '❯' : ' '} 1. [x] Buzz`,
				`${at === 2 ? '❯' : ' '} 2. [${ding}] Ding`,
				'  3. [✔] Silence',
				'  Submit',
				'Enter to submit answer · Esc to cancel'
			].join('\n');
		herdr.screens.push(sounds(' ', 1), sounds(' ', 2), sounds('x', 2), sounds('x', 2));
		const seen = watch(2);
		const result = await answer(2);
		// The highlight arriving on the row is not the tick; the box filling is.
		expect(seen).toEqual([false, true]);
		expect(budget()).toBe(500);
		expect(result).toMatchObject({ chose: 'Ding', outcome: 'accepted' });
	});

	it('does not take an empty box in some other question for the tick', async () => {
		// A plain question answered, then an unrelated checklist with an unticked
		// box at the same number: nothing was asked to tick, and nothing was.
		const checklist = [
			'Pick sounds:',
			'',
			'❯ 1. [x] Buzz',
			'  2. [ ] Ding',
			'  Submit',
			'Enter to submit answer · Esc to cancel'
		].join('\n');
		herdr.screens.push(DIALOG, checklist, checklist);
		const seen = watch(1);
		const result = await answer(2);
		// A different question, so the wait can stop; but it is not the tick.
		expect(seen).toEqual([true]);
		expect(result).toMatchObject({ chose: 'Green', outcome: 'unknown' });
	});
});
