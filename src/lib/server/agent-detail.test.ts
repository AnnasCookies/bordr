import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentDetail } from '#lib/types.js';

const fixture = vi.hoisted(() => ({
	raw: {} as Record<string, unknown>,
	visible: '',
	tail: '',
	head: '',
	questions: '',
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
	) => (head ? fixture.head : fixture.tail),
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
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function read(pane = 'fixture'): Promise<AgentDetail> {
	const response = await GET({
		params: { pane },
		url: new URL('http://localhost/api/agents/fixture?bytes=1024')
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

	it('reads the question lines on the machine a remote session runs on', async () => {
		await local('codex', transcript);
		fixture.raw.pane_id = 'remote~fixture';
		fixture.tail = transcript.slice(-1024);
		fixture.questions = question;
		fixture.visible = collapsed;
		expect((await read('remote~fixture')).picker?.question).toBe('Where will you test Sera?');
	});
});
