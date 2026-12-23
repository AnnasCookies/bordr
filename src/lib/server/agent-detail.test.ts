import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentDetail } from '#lib/types.js';
import { codexAdapter } from './transcript/codex';

const fixture = vi.hoisted(() => ({
	raw: {} as Record<string, unknown>,
	visible: '',
	tail: '',
	head: '',
	questions: '',
	/** Fails any read wider than the default window. */
	widerFails: false,
	imagesAsked: [] as Array<{ machine: string; paths: string[] }>
}));
vi.mock('#lib/server/herdr/index.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/server/herdr/index.js')>()),
	rawAgent: async () => fixture.raw,
	paneAsksSecret: async () => false,
	rawPane: async () => fixture.raw,
	rawAgents: async () => [fixture.raw],
	readVisible: async () => fixture.visible,
	readPane: async () => fixture.visible
}));
vi.mock('#lib/server/herdr/branches.js', () => ({ branchesFor: async () => new Map() }));
vi.mock('#lib/server/herdr/pulls.js', () => ({ pullFor: () => null }));
vi.mock('#lib/server/herdr/connections.js', () => ({
	connectionFor: () => null,
	ensureConnection: async () => ({ machine: { id: 'remote', label: 'Fixture' } }),
	remoteTranscriptTail: async (
		_machine: unknown,
		_agent: string,
		_session: string,
		_bytes: number,
		head = false
	) => {
		if (fixture.widerFails && _bytes > 1_048_576) throw new Error('fixture read failure');
		return head ? fixture.head : fixture.tail.slice(-_bytes);
	},
	remoteQuestionLines: async () => fixture.questions,
	remoteImages: async (machine: { id: string }, paths: string[]) => {
		fixture.imagesAsked.push({ machine: machine.id, paths });
		return new Map(paths.map((path) => [path, { src: 'data:image/png;base64,AAAA', bytes: 3 }]));
	}
}));
import { GET } from '../../routes/api/agents/[pane]/+server';
import { toSummary } from '#lib/server/herdr/index.js';
import { enrichAgents, resetScreenCache } from './enrich';

const dirs: string[] = [];
afterEach(async () => {
	fixture.widerFails = false;
	vi.restoreAllMocks();
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function read(pane = 'fixture', bytes = 1024): Promise<AgentDetail> {
	const response = await GET({
		params: { pane },
		url: new URL('http://localhost/api/agents/fixture?bytes=' + bytes)
	} as Parameters<typeof GET>[0]);
	return response.json();
}
async function local(agent: string, text: string) {
	const dir = await mkdtemp(join(tmpdir(), 'bordr-detail-'));
	dirs.push(dir);
	const path = join(dir, 'session.jsonl');
	await writeFile(path, text);
	fixture.raw = {
		pane_id: 'fixture',
		agent,
		agent_status: 'working',
		cwd: '/pane',
		agent_session: { value: path },
		state_change_seq: Date.now()
	};
	fixture.visible = '── ⠹ Reviewing ──\ncustom footer';
}

it('recovers header cwd and middle model switches without changing active lifecycle', async () => {
	const record = (modelId: string) => JSON.stringify({ type: 'model_change', modelId }) + '\n';
	const padding = '{"type":"custom"}\n'.repeat(3000);
	await local(
		'pi',
		'{"type":"session","cwd":"/agent"}\n' + record('opening') + padding + record('middle') + padding
	);
	const detail = await read();
	expect(detail.cwd).toBe('/agent');
	expect(detail.model).toBe('middle');
	expect(detail.status).toBe('working');
	expect(detail.paneCwd).toBe('/pane');
});
it('applies queue redaction locally and remotely; remote missing model stays unknown', async () => {
	const queue = JSON.stringify({
		type: 'queue-operation',
		operation: 'enqueue',
		content: 'TOKEN=fixture-secret',
		timestamp: new Date().toISOString()
	});
	await local('claude', queue);
	expect(JSON.stringify((await read()).queue)).not.toContain('fixture-secret');
	fixture.raw.pane_id = 'remote~fixture';
	fixture.tail = queue;
	fixture.head = '{"cwd":"/remote-agent"}\n';
	const detail = await read('remote~fixture');
	expect(detail.cwd).toBe('/remote-agent');
	expect(detail.model).toBe('');
	expect(JSON.stringify(detail.queue)).not.toContain('fixture-secret');
});
it('offers older messages when a full remote window holds non-ASCII text', async () => {
	fixture.raw.pane_id = 'remote~fixture';
	// Fills the 1024 bytes the test asks for in far fewer characters.
	fixture.tail = `{"type":"user","message":{"role":"user","content":"${'●'.repeat(340)}"}}\n`;
	expect(Buffer.byteLength(fixture.tail)).toBeGreaterThanOrEqual(1024);
	expect(fixture.tail.length).toBeLessThan(1024);
	expect((await read('remote~fixture')).hasMore).toBe(true);
});
it('shows a picture a remote agent sent, fetched from the machine it is on', async () => {
	await local('claude', '');
	fixture.raw.pane_id = 'remote~fixture';
	fixture.imagesAsked = [];
	fixture.tail =
		JSON.stringify({
			type: 'assistant',
			message: {
				role: 'assistant',
				content: [
					{ type: 'tool_use', id: 'send', name: 'SendUserFile', input: { files: ['/shots/a.png'] } }
				]
			}
		}) + '\n';
	const detail = await read('remote~fixture');
	expect(fixture.imagesAsked).toEqual([{ machine: 'remote', paths: ['/shots/a.png'] }]);
	expect(detail.messages.flatMap((message) => message.blocks ?? [])).toContainEqual({
		kind: 'image',
		src: 'data:image/png;base64,AAAA',
		caption: ''
	});
});

it('preserves lifecycle on degraded snapshots and suppresses non-live OMP asks in detail and list', async () => {
	const ask = JSON.stringify({
		type: 'message',
		message: {
			role: 'assistant',
			content: [
				{
					type: 'toolCall',
					id: 'ask',
					name: 'ask',
					arguments: { questions: [{ question: 'Choose', options: ['one', 'two'] }] }
				}
			]
		}
	});
	await local('omp', ask);
	expect((await read()).picker).toBeNull();
	const [summary] = await enrichAgents([toSummary(fixture.raw)]);
	expect(summary.picker).toBeNull();
	expect(summary.status).toBe('working');
	fixture.raw.agent = 'unsupported';
	const fallback = await read();
	expect(fallback.degraded).toBe('no-adapter');
	expect(fallback.status).toBe('working');
	expect(fallback.statusDiagnostic).toBeUndefined();
});

it('preserves approval subject identity in Home summary projection', async () => {
	resetScreenCache();
	await local('claude', '');
	fixture.visible = [
		'╭──────────────────────────────────────────────╮',
		'│ Bash command                                 │',
		'│ echo synthetic-subject                       │',
		'│ Do you want to proceed?                       │',
		'│ ❯ 1. Yes                                     │',
		'│   2. No                                      │',
		'╰──────────────────────────────────────────────╯'
	].join('\n');
	const [summary] = await enrichAgents([toSummary(fixture.raw)]);
	expect(summary.picker?.context).toContain('echo synthetic-subject');
});

it('recovers the earlier Codex prompt across a busy tool run locally and remotely', async () => {
	const prompt = (text: string) =>
		JSON.stringify({
			type: 'response_item',
			payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] }
		}) + '\n';
	const noise = (
		JSON.stringify({ type: 'event_msg', payload: { pad: 'x'.repeat(12000) } }) + '\n'
	).repeat(100);
	const transcript = prompt('first') + noise + prompt('second') + prompt('third');
	await local('codex', transcript);
	fixture.tail = transcript;
	for (const pane of ['fixture', 'remote~fixture']) {
		fixture.raw.pane_id = pane;
		const detail = await read(pane, 1048576);
		expect(detail.messages.map((m) => m.text)).toEqual(['first', 'second', 'third']);
		expect(detail.hasMore).toBe(false);
	}
});

it('keeps the default Codex window when three recent prompts already fit', async () => {
	const prompt =
		JSON.stringify({
			type: 'response_item',
			payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'recent' }] }
		}) + '\n';
	await local(
		'codex',
		prompt +
			('{"type":"event_msg","pad":"' + 'x'.repeat(12000) + '"}\n').repeat(100) +
			prompt.repeat(3)
	);
	const detail = await read('fixture', 1048576);
	expect(detail.messages).toHaveLength(3);
	expect(detail.hasMore).toBe(true);
});

describe('a Codex prompt that "Load earlier" would take away', () => {
	const prompt = (text: string) =>
		JSON.stringify({
			type: 'response_item',
			payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] }
		});
	const event = (size: number) => JSON.stringify({ type: 'event_msg', pad: 'x'.repeat(size) });
	// Three times the default window lands inside the 3.3 MB event, so the
	// automatic wider read doubles past the 4 MiB the first manual step asks for.
	const recent = [
		...Array.from({ length: 28 }, () => event(10)),
		event(3_300_000),
		prompt('second')
	];
	const lines = (...all: string[]) => all.join('\n') + '\n';
	/** "first" and all after it, exactly the first manual step long: that read drops its first line. */
	const aligned = (pad: number) => lines(prompt('first'), event(pad), ...recent);

	it.each([
		['past the first step', lines(event(2_100_000), prompt('first'), event(1_600_000), ...recent)],
		[
			'exactly at the first step',
			lines(event(2_500_000)) + aligned(4 * 1_048_576 - Buffer.byteLength(aligned(0)))
		]
	])('is not shown when it sits %s', async (_, transcript) => {
		await local('codex', transcript);
		const prompts = async (mebibytes: number) =>
			(await read('fixture', mebibytes * 1_048_576)).messages.map((m) => m.text);
		const shown = await prompts(1);
		expect(shown).toContain('second');
		for (const step of [4, 16]) expect(await prompts(step)).toEqual(expect.arrayContaining(shown));
	});
});

describe('a wider Codex read that goes wrong', () => {
	const message = (role: string, text: string) =>
		JSON.stringify({
			type: 'response_item',
			payload: { type: 'message', role, content: [{ type: 'input_text', text }] }
		});
	const busy = Array.from({ length: 100 }, () =>
		JSON.stringify({ type: 'event_msg', pad: 'x'.repeat(12000) })
	);
	/** A first window holding one recent prompt, and more than a window before it. */
	const transcript = (older: string) =>
		[older, ...busy, message('user', 'recent')].join('\n') + '\n';
	async function shown(pane: string) {
		const detail = await read(pane, 1_048_576);
		expect(detail.degraded).toBe('none');
		return { texts: detail.messages.map((m) => m.text), hasMore: detail.hasMore };
	}

	it('keeps the recent conversation when the wider read is rejected', async () => {
		await local('codex', '');
		fixture.raw.pane_id = 'remote~fixture';
		fixture.tail = transcript(message('user', 'older'));
		fixture.widerFails = true;
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await shown('remote~fixture')).toEqual({ texts: ['recent'], hasMore: true });
	});

	it('keeps it when the wider parse throws, without logging the transcript', async () => {
		await local('codex', transcript(message('user', 'older')));
		const parse = codexAdapter.parse;
		vi.spyOn(codexAdapter, 'parse').mockImplementation((jsonl) => {
			if (jsonl.includes('older')) throw new TypeError('older');
			return parse(jsonl);
		});
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await shown('fixture')).toEqual({ texts: ['recent'], hasMore: true });
		expect(warn.mock.calls).toEqual([['bordr: could not widen a codex conversation: TypeError']]);
	});

	it('keeps it beside an older malformed question', async () => {
		const question = JSON.stringify({
			type: 'response_item',
			payload: {
				type: 'function_call',
				name: 'request_user_input_async',
				call_id: 'call_1',
				arguments: JSON.stringify({ questions: [{ title: 5, options: ['Red'] }] })
			}
		});
		await local('codex', transcript(question));
		expect((await shown('fixture')).texts).toContain('recent');
	});
});

it('shows a quiet Codex welcome only while the idle screen contains no real output', async () => {
	fixture.raw = { pane_id: 'fixture', agent: 'codex', agent_status: 'idle', cwd: '/pane' };
	fixture.visible = [
		'  >_ OpenAI Codex (v0.177.4)',
		'  ~/bordr',
		('    ' + '\u2800'.repeat(120) + '\n').repeat(16),
		'› Ask Codex to do anything',
		'← for agents · ? for shortcuts',
		'GPT-6.3-Astra default · ~/bordr · Ready'
	].join('\n');
	const welcome = await read();
	expect(welcome.degradedMessage).toBe('Codex is ready.');
	expect(welcome.messages).toEqual([]);
	expect(welcome.screenTail).toContain('Ask Codex');
	fixture.visible = fixture.visible.replace('› Ask', 'Connection failed\n› Ask');
	const failed = await read();
	expect(failed.messages[0].text).toContain('Connection failed');
	expect(failed.messages[0].text).not.toContain('\u2800');
});

describe('a question codex parked behind more than the window', () => {
	const question = JSON.stringify({
		type: 'response_item',
		payload: {
			type: 'function_call',
			name: 'request_user_input_async',
			call_id: 'call_1',
			arguments: JSON.stringify({
				questions: [{ title: 'Where will you test Sera?', options: ['Staging', 'Local'] }]
			})
		}
	});
	const work = (n: number) =>
		JSON.stringify({
			type: 'response_item',
			payload: {
				type: 'message',
				role: 'assistant',
				content: [{ type: 'output_text', text: `Checked part ${n}.` }]
			}
		});
	// The test reads a 1024-byte window; this is several times that.
	const transcript = [question, ...Array.from({ length: 40 }, (_, n) => work(n))].join('\n') + '\n';
	const collapsed = [
		'• Checked part 39.',
		'',
		'  ? 1 question',
		'    shift+← to answer',
		'',
		'› Ask Codex to do anything'
	].join('\n');

	it('offers the question while the screen shows it parked', async () => {
		await local('codex', transcript);
		fixture.visible = collapsed;
		const detail = await read();
		expect(detail.picker?.question).toBe('Where will you test Sera?');
		expect(detail.picker?.answer).toBe('text');
		expect(detail.status).toBe('blocked');
	});

	/** The parsed dialog keeps one row of a question that wraps, and the page must know it as the same card. */
	it('says which question an opened dialog is, only when all of it is on screen', async () => {
		const [title, options] = [
			'Where will you test Sera? The staging site needs a deploy first, so pick with care.',
			['Staging', 'Local']
		];
		await local('codex', question.replace('Where will you test Sera?', title) + '\n');
		const dialog = (rows: string[]) =>
			[
				...rows.map((row) => `  ${row}`),
				'',
				'  › 1. Staging',
				'    2. Local',
				'    3. Other (write an answer)',
				'',
				'  enter submit   ctrl + ] skip'
			].join('\n');
		fixture.visible = dialog([title.slice(0, 48), title.slice(49)]);
		const wrapped = (await read()).picker;
		expect(wrapped?.question).not.toBe(title);
		expect(wrapped?.openedFrom).toEqual({ question: title, answers: options });
		// Another question with the same answers, whose words the pending one contains.
		fixture.visible = dialog(['Where will you test Sera?']);
		const other = (await read()).picker;
		expect(other?.question).toBe('Where will you test Sera?');
		expect(other?.openedFrom).toBeUndefined();
	});

	it('offers nothing from further back once the screen no longer shows it', async () => {
		await local('codex', transcript);
		fixture.visible = '› Ask Codex to do anything';
		expect((await read()).picker).toBeNull();
	});

	it('offers no card for a question only the wider history read reaches', async () => {
		// Between one and three default windows back: shown, but out of the
		// reach of the answer route, so a tap on a card would be refused.
		const busy = Array.from({ length: 125 }, () =>
			JSON.stringify({ type: 'event_msg', pad: 'x'.repeat(12000) })
		);
		const long = [question, ...busy, work(1)].join('\n') + '\n';
		await local('codex', long);
		fixture.tail = long;
		fixture.questions = question;
		for (const pane of ['fixture', 'remote~fixture']) {
			fixture.raw.pane_id = pane;
			fixture.visible = '› Ask Codex to do anything';
			const quiet = await read(pane, 1_048_576);
			expect(quiet.messages.some((m) => m.ask)).toBe(true);
			expect(quiet.picker).toBeNull();
			expect(quiet.status).toBe('working');

			fixture.visible = collapsed;
			const parked = await read(pane, 1_048_576);
			expect(parked.picker?.question).toBe('Where will you test Sera?');
			expect(parked.status).toBe('blocked');
		}
	});

	it('reads the question lines on the machine a remote session runs on', async () => {
		await local('codex', transcript);
		fixture.raw.pane_id = 'remote~fixture';
		fixture.tail = transcript.slice(-1024);
		fixture.questions = question;
		fixture.visible = collapsed;
		expect((await read('remote~fixture')).picker?.question).toBe('Where will you test Sera?');
	});
});
