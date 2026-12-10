import { describe, expect, it, vi } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listSubagents, readSubagent, subagentsDir } from './subagents';

// The real readFile, counted: the Pi scan cache is only worth having if an
// unchanged transcript is not read again, and a count is what can show that.
vi.mock('node:fs/promises', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:fs/promises')>();
	return { ...actual, readFile: vi.fn(actual.readFile) };
});

/** A session transcript with a subagents directory beside it, as Claude Code lays it out. */
function session(agents: { id: string; meta?: object; lines?: string[] }[]): string {
	const project = mkdtempSync(join(tmpdir(), 'bordr-sub-'));
	const id = 'sess-1';
	const transcript = join(project, `${id}.jsonl`);
	writeFileSync(transcript, '');
	const dir = join(project, id, 'subagents');
	mkdirSync(dir, { recursive: true });
	for (const a of agents) {
		if (a.meta) writeFileSync(join(dir, `${a.id}.meta.json`), JSON.stringify(a.meta));
		if (a.lines) writeFileSync(join(dir, `${a.id}.jsonl`), a.lines.join('\n'));
	}
	return transcript;
}

const entry = (at: string) => JSON.stringify({ type: 'assistant', timestamp: at });

const PI_CHILD = '4e88d2cd-c852-4fed-ba74-4e59344a8582';

/** The child's final assistant turn: a reply, or a tool call still waiting. */
const PI_REPLY = { content: [{ type: 'text', text: 'Found it.' }], stopReason: 'stop' };
const PI_CALL = {
	content: [{ type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: '/tmp/x' } }],
	stopReason: 'toolUse'
};

function piSession(done: boolean): string {
	return piSessionEnding(done ? PI_REPLY : PI_CALL);
}

function piSessionEnding(last: { content: unknown[]; stopReason: string }): string {
	const project = mkdtempSync(join(tmpdir(), 'bordr-pi-sub-'));
	const id = 'sess-pi';
	const transcript = join(project, `${id}.jsonl`);
	writeFileSync(transcript, '');
	const dir = join(project, id, PI_CHILD, 'run-0');
	mkdirSync(dir, { recursive: true });
	const records = [
		{
			type: 'session_info',
			timestamp: '2026-09-18T16:27:29.039Z',
			name: 'subagent-plan-a3b895d0-d05b-4ddf-a97f-dbf7246b1283-1'
		},
		{
			type: 'message',
			timestamp: '2026-09-18T16:27:30.000Z',
			message: {
				role: 'user',
				content: [{ type: 'text', text: 'Map the terminal ownership path' }]
			}
		},
		{
			type: 'message',
			timestamp: '2026-09-18T16:28:00.000Z',
			message: { role: 'assistant', ...last }
		}
	];
	writeFileSync(
		join(dir, 'session.jsonl'),
		records.map((record) => JSON.stringify(record)).join('\n')
	);
	return transcript;
}

describe('subagentsDir', () => {
	it('sits beside the session, named after it', () => {
		expect(subagentsDir('/p/sess-1.jsonl')).toBe('/p/sess-1/subagents');
	});
});

describe('listSubagents', () => {
	it('reads what each agent is and who asked for it', async () => {
		const t = session([
			{
				id: 'agent-aaa',
				meta: {
					agentType: 'Explore',
					description: 'Map ccd-review repo',
					toolUseId: 'toolu_01N5',
					spawnDepth: 1
				},
				lines: [entry('2026-09-12T17:10:55.955Z'), entry('2026-09-12T17:11:02.000Z')]
			}
		]);
		const [agent] = await listSubagents(t);
		expect(agent.agentType).toBe('Explore');
		expect(agent.description).toBe('Map ccd-review repo');
		expect(agent.toolUseId).toBe('toolu_01N5');
		expect(agent.entries).toBe(2);
		expect(agent.lastAt).toBe(Date.parse('2026-09-12T17:11:02.000Z'));
	});

	it('reads an unchanged agent once, and again only after it is written to', async () => {
		const t = session([
			{
				id: 'agent-ccc',
				meta: { agentType: 'Explore' },
				lines: [entry('2026-09-12T17:10:55.955Z')]
			}
		]);
		const file = join(subagentsDir(t), 'agent-ccc.jsonl');
		const reads = () =>
			vi.mocked(readFile).mock.calls.filter(([path]) => String(path) === file).length;
		const before = reads();
		await listSubagents(t);
		await listSubagents(t);
		expect(reads() - before).toBe(1);

		appendFileSync(file, `\n${entry('2026-09-12T17:12:00.000Z')}`);
		const [agent] = await listSubagents(t);
		expect(reads() - before).toBe(2);
		expect(agent.entries).toBe(2);
	});

	it('puts the most recently active first', async () => {
		const t = session([
			{ id: 'agent-old', meta: { agentType: 'a' }, lines: [entry('2026-09-12T10:00:00.000Z')] },
			{ id: 'agent-new', meta: { agentType: 'b' }, lines: [entry('2026-09-12T18:00:00.000Z')] }
		]);
		expect((await listSubagents(t)).map((a) => a.id)).toEqual(['agent-new', 'agent-old']);
	});

	it('skips a sidecar whose transcript has not appeared yet', async () => {
		// An agent you cannot open is worse than one you cannot see — it reads
		// as a fault in bordr rather than an agent that has not started.
		const t = session([{ id: 'agent-ghost', meta: { agentType: 'Explore' } }]);
		expect(await listSubagents(t)).toEqual([]);
	});

	it('survives a half-written final line, which is normal while one runs', async () => {
		const t = session([
			{
				id: 'agent-live',
				meta: { agentType: 'x' },
				lines: [entry('2026-09-12T12:00:00.000Z'), '{"partial']
			}
		]);
		const [agent] = await listSubagents(t);
		expect(agent.lastAt).toBe(Date.parse('2026-09-12T12:00:00.000Z'));
	});

	it('marks a Claude child done from its own final end_turn', async () => {
		const t = session([
			{
				id: 'agent-done',
				meta: { agentType: 'general-purpose', toolUseId: 'toolu_async' },
				lines: [
					JSON.stringify({
						type: 'assistant',
						timestamp: '2026-09-19T17:26:29.463Z',
						message: { role: 'assistant', stop_reason: 'end_turn', content: [] }
					})
				]
			}
		]);
		expect((await listSubagents(t))[0].done).toBe(true);
	});

	it('does not mistake Claude async launch acknowledgement for completion', async () => {
		const t = session([
			{
				id: 'agent-live',
				meta: { agentType: 'general-purpose', toolUseId: 'toolu_async' },
				lines: [
					JSON.stringify({
						type: 'assistant',
						timestamp: '2026-09-19T17:20:00.000Z',
						message: { role: 'assistant', stop_reason: 'tool_use', content: [] }
					})
				]
			}
		]);
		const launch = JSON.stringify({
			type: 'user',
			timestamp: '2026-09-19T17:19:52.626Z',
			message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_async' }] },
			toolUseResult: { status: 'async_launched' }
		});
		expect((await listSubagents(t, launch))[0].done).toBe(false);
	});

	it('finishes a child whose result scrolled out of the transcript tail', async () => {
		const t = session([
			{
				id: 'agent-old',
				meta: { agentType: 'Explore', toolUseId: 'toolu_gone' },
				// Last wrote at 06:26; the tail below starts at 09:00, and holds no result.
				lines: [
					JSON.stringify({
						type: 'user',
						timestamp: '2026-10-06T06:26:22.180Z',
						message: { role: 'user' }
					})
				]
			}
		]);
		const tail = entry('2026-10-06T09:00:00.000Z');
		// Silence is not completion: a long-running tool may not have written yet.
		expect((await listSubagents(t, tail))[0].done).toBe(false);
		expect((await listSubagents(t, entry('2026-10-06T06:00:00.000Z')))[0].done).toBe(false);
		expect((await listSubagents(t))[0].done).toBe(false);
		appendFileSync(
			t,
			JSON.stringify({
				type: 'queue-operation',
				timestamp: '2026-10-06T06:30:00.000Z',
				content:
					'<task-notification><tool-use-id>toolu_gone</tool-use-id><status>completed</status></task-notification>'
			}) + '\n'
		);
		expect((await listSubagents(t, tail))[0].done).toBe(true);
		// A later resume can also be older than the tail. The old result cannot finish it.
		appendFileSync(
			join(subagentsDir(t), 'agent-old.jsonl'),
			'\n' +
				JSON.stringify({
					type: 'user',
					timestamp: '2026-10-06T08:00:00.000Z',
					message: { role: 'user' }
				})
		);
		expect((await listSubagents(t, tail))[0].done).toBe(false);
	});

	it('uses an async completion notification but honours a later resume', async () => {
		const t = session([
			{
				id: 'agent-resumable',
				meta: { agentType: 'general-purpose', toolUseId: 'toolu_async' },
				lines: [
					JSON.stringify({
						type: 'user',
						timestamp: '2026-09-19T17:27:00.000Z',
						message: { role: 'user', content: 'Check one more thing' }
					})
				]
			}
		]);
		const completed = JSON.stringify({
			type: 'queue-operation',
			timestamp: '2026-09-19T17:26:29.484Z',
			content:
				'<task-notification><tool-use-id>toolu_async</tool-use-id><status>completed</status></task-notification>'
		});
		expect((await listSubagents(t, completed))[0].done).toBe(false);
	});

	it('reads Pi child runs and uses their stopped transcript as completion', async () => {
		const [agent] = await listSubagents(piSession(true));
		expect(agent).toMatchObject({
			id: `pi-${PI_CHILD}-run-0`,
			agentType: 'plan',
			description: 'Map the terminal ownership path',
			toolUseId: 'a3b895d0-d05b-4ddf-a97f-dbf7246b1283',
			entries: 3,
			done: true
		});
		expect(agent.lastAt).toBe(Date.parse('2026-09-18T16:28:00.000Z'));
	});

	it('keeps a Pi child with an unanswered tool call running', async () => {
		const [agent] = await listSubagents(piSession(false));
		expect(agent.done).toBe(false);
	});

	it('finishes a Pi child whose last turn failed, even mid tool call', async () => {
		// Pi ends the run on `error` before running any call in that message,
		// so the unanswered call is never going to be answered.
		const [agent] = await listSubagents(piSessionEnding({ ...PI_CALL, stopReason: 'error' }));
		expect(agent.done).toBe(true);
	});

	it('finishes a Pi child that was aborted', async () => {
		const [agent] = await listSubagents(piSessionEnding({ ...PI_CALL, stopReason: 'aborted' }));
		expect(agent.done).toBe(true);
	});

	it('finishes a Pi child cut off by length, unless the cut-off turn asked for tools', async () => {
		const [cut] = await listSubagents(piSessionEnding({ ...PI_REPLY, stopReason: 'length' }));
		expect(cut.done).toBe(true);
		// Pi fails truncated tool calls and asks the model again: still running.
		const [retrying] = await listSubagents(piSessionEnding({ ...PI_CALL, stopReason: 'length' }));
		expect(retrying.done).toBe(false);
	});

	it.each(['length', 'stop'])(
		'keeps a Pi child running after its %s turn asked for tools, answered or not',
		async (stopReason) => {
			// Once the results land nothing is unanswered, but Pi hands them back to
			// the model for another turn, so the run is not over.
			const transcript = piSessionEnding({ ...PI_CALL, stopReason });
			const file = join(transcript.replace(/\.jsonl$/, ''), PI_CHILD, 'run-0', 'session.jsonl');
			appendFileSync(
				file,
				'\n' +
					JSON.stringify({
						type: 'message',
						timestamp: '2026-09-18T16:29:00.000Z',
						message: { role: 'toolResult', toolCallId: 'call-1', content: [] }
					})
			);
			const [agent] = await listSubagents(transcript);
			expect(agent.done).toBe(false);
		}
	);

	it('does not read an unchanged Pi child transcript again', async () => {
		const transcript = piSession(false);
		const file = join(transcript.replace(/\.jsonl$/, ''), PI_CHILD, 'run-0', 'session.jsonl');
		const reads = () => vi.mocked(readFile).mock.calls.filter(([path]) => path === file).length;

		expect((await listSubagents(transcript))[0].done).toBe(false);
		expect((await listSubagents(transcript))[0].done).toBe(false);
		expect(reads()).toBe(1);

		// A change to the file is seen on the very next poll.
		appendFileSync(
			file,
			'\n' +
				JSON.stringify({
					type: 'message',
					timestamp: '2026-09-18T16:29:00.000Z',
					message: { role: 'toolResult', toolCallId: 'call-1', content: [] }
				}) +
				'\n' +
				JSON.stringify({
					type: 'message',
					timestamp: '2026-09-18T16:29:30.000Z',
					message: { role: 'assistant', ...PI_REPLY }
				})
		);
		const [agent] = await listSubagents(transcript);
		expect(reads()).toBe(2);
		expect(agent).toMatchObject({ done: true, entries: 5 });
	});

	it('says nothing for a session that never spawned one', async () => {
		const project = mkdtempSync(join(tmpdir(), 'bordr-nosub-'));
		const t = join(project, 'sess-1.jsonl');
		writeFileSync(t, '');
		expect(await listSubagents(t)).toEqual([]);
	});
});

describe('readSubagent', () => {
	it('returns the transcript for a known agent', async () => {
		const t = session([
			{ id: 'agent-aaa', meta: { agentType: 'x' }, lines: [entry('2026-09-12T12:00:00.000Z')] }
		]);
		expect(await readSubagent(t, 'agent-aaa')).toContain('assistant');
	});

	it('returns a Pi child transcript through its closed-shape id', async () => {
		expect(await readSubagent(piSession(true), `pi-${PI_CHILD}-run-0`)).toContain('Found it.');
	});

	it('refuses an id that could address anything but a sibling file', async () => {
		// The id lands in a path, so traversal has to be impossible by shape.
		const t = session([{ id: 'agent-aaa', meta: {}, lines: ['{}'] }]);
		for (const bad of [
			'../../../etc/passwd',
			'agent-../x',
			'',
			'agent-a/b',
			'not-an-agent',
			`pi-${PI_CHILD}-run-../1`,
			'pi-not-a-uuid-run-0'
		]) {
			expect(await readSubagent(t, bad), bad).toBeNull();
		}
	});
});

describe('workflow agents', () => {
	it('lists each run agent, done only once the journal has its result', async () => {
		const transcript = session([]);
		const sess = transcript.replace(/\.jsonl$/, '');
		const run = join(sess, 'subagents', 'workflows', 'wf_abc-123');
		mkdirSync(run, { recursive: true });
		mkdirSync(join(sess, 'workflows', 'scripts'), { recursive: true });
		writeFileSync(join(sess, 'workflows', 'scripts', 'kb-import-wf_abc-123.js'), '');
		for (const [id, label] of [
			['a1', 'write:email'],
			['a2', 'write:apps']
		]) {
			writeFileSync(
				join(run, `agent-${id}.meta.json`),
				JSON.stringify({
					agentType: 'workflow-subagent',
					description: label,
					workflowPhase: 'Write'
				})
			);
			writeFileSync(join(run, `agent-${id}.jsonl`), entry('2026-09-23T18:00:00Z'));
		}
		writeFileSync(
			join(run, 'journal.jsonl'),
			[
				{ type: 'launched' },
				{ type: 'started', agentId: 'a1' },
				{ type: 'started', agentId: 'a2' },
				{ type: 'result', agentId: 'a1' }
			]
				.map((r) => JSON.stringify(r))
				.join('\n')
		);

		writeFileSync(join(run, 'invalid name.meta.json'), '{}');
		writeFileSync(join(run, 'invalid name.jsonl'), entry('2026-09-23T18:00:00Z'));
		const agents = await listSubagents(transcript);
		expect(agents).toHaveLength(2);
		const byLabel = Object.fromEntries(agents.map((a) => [a.description, a]));
		expect(byLabel['write:email']).toMatchObject({
			id: 'wf_abc-123.agent-a1',
			agentType: 'Write',
			done: true,
			workflow: { runId: 'wf_abc-123', name: 'kb-import' }
		});
		expect(byLabel['write:apps'].done).toBe(false);
		const notice = JSON.stringify({
			type: 'queue-operation',
			timestamp: '2026-09-23T19:00:00Z',
			content:
				'<task-notification><task-id>wf_abc-123</task-id><status>killed</status></task-notification>'
		});
		const interrupted = (await listSubagents(transcript, notice)).find(
			(a) => a.id === 'wf_abc-123.agent-a2'
		);
		expect(interrupted?.workflow?.termination).toBe('killed');
		expect(interrupted?.done).toBe(false); // parent termination is not a successful child result
		expect(await readSubagent(transcript, 'wf_abc-123.agent-a2')).toBe(
			entry('2026-09-23T18:00:00Z')
		);
		expect(await readSubagent(transcript, 'wf_abc-123.agent-a2/../../x')).toBeNull();
		appendFileSync(
			join(run, 'journal.jsonl'),
			'\n' + JSON.stringify({ type: 'started', agentId: 'a1' })
		);
		expect(
			(await listSubagents(transcript)).find((a) => a.id === 'wf_abc-123.agent-a1')?.done
		).toBe(false);
		expect(
			(await listSubagents(transcript, notice)).find((a) => a.id === 'wf_abc-123.agent-a1')
				?.workflow?.termination
		).toBeUndefined();
	});

	it('does not invent running children when their lifecycle journal is unreadable', async () => {
		const transcript = session([]);
		const run = join(transcript.replace(/\.jsonl$/, ''), 'subagents', 'workflows', 'wf_denied');
		mkdirSync(run, { recursive: true });
		writeFileSync(join(run, 'agent-a.meta.json'), '{}');
		writeFileSync(join(run, 'agent-a.jsonl'), entry('2026-10-06T06:00:00Z'));
		vi.mocked(readFile).mockRejectedValueOnce(
			Object.assign(new Error('fixture denied'), { code: 'EACCES' })
		);
		const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			expect(await listSubagents(transcript)).toEqual([]);
			expect(warning).toHaveBeenCalled();
		} finally {
			warning.mockRestore();
		}
	});

	it('keeps cache hits when a workflow has more files than the cache can hold', async () => {
		const transcript = session([]);
		const run = join(transcript.replace(/\.jsonl$/, ''), 'subagents', 'workflows', 'wf_large');
		mkdirSync(run, { recursive: true });
		writeFileSync(join(run, 'journal.jsonl'), '{}\n');
		for (let n = 0; n < 300; n++) {
			writeFileSync(join(run, `agent-${n}.meta.json`), '{}');
			writeFileSync(join(run, `agent-${n}.jsonl`), entry('2026-10-06T06:00:00Z'));
		}
		expect(await listSubagents(transcript)).toHaveLength(300);
		vi.mocked(readFile).mockClear();
		await listSubagents(transcript);
		const reads = vi
			.mocked(readFile)
			.mock.calls.filter(
				([path]) => String(path).endsWith('.jsonl') && !String(path).endsWith('journal.jsonl')
			);
		expect(reads).toHaveLength(44);
	});
});
