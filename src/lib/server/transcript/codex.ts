import { access, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { toResult } from './claude';
import { fromBlocks, type Adapter, type Block, type Message } from './types';

interface ContentBlock {
	image_url?: string;
	type?: string;
	text?: string;
}

interface Payload {
	type?: string;
	role?: string;
	content?: ContentBlock[];
	name?: string;
	arguments?: string;
	call_id?: string;
	input?: string;
	output?: unknown;
	action?: { command?: string[] };
}

interface Entry {
	timestamp?: string;
	type?: string;
	payload?: Payload;
}

/** Text-bearing block types across codex payload shapes. */
const TEXT_TYPES = new Set(['output_text', 'input_text', 'text']);

/**
 * A message that is exactly one `<tag …>…</tag>` wrapper, open and close
 * matching, with no earlier close of the same tag. The per-character
 * lookahead is what makes `<a>x</a> and <a>y</a>` fail — two wrappers.
 */
const SINGLE_TAG_WRAPPER = /^<([A-Za-z_][\w-]*)(?:\s[^>]*)?>(?:(?!<\/\1>)[\s\S])*<\/\1>$/;

/**
 * codex injects the project's AGENTS.md as a USER message, so without this
 * the conversation opens with a wall of instructions the user never typed.
 * It wraps the rest of its scaffolding — `<environment_context>`,
 * `<user_instructions>`, `<recommended_plugins>` and whatever comes next —
 * in a single tag the same way, so any lone well-formed wrapper is treated
 * as injected. A person who merely mentions a tag mid-sentence is not.
 */
function isInjectedContext(text: string): boolean {
	const trimmed = text.trim();
	return (
		/^#\s*AGENTS\.md instructions/i.test(trimmed) ||
		(text.includes('<INSTRUCTIONS>') && text.includes('</INSTRUCTIONS>')) ||
		/^<environment_context>/i.test(trimmed) ||
		/^<user_instructions>/i.test(trimmed) ||
		SINGLE_TAG_WRAPPER.test(trimmed)
	);
}

/** A call's first question, the only one a card offers, and what names its answer. */
interface Question {
	ask: NonNullable<Message['ask']>;
	id: string | null;
	/** How many questions the call asked. */
	count: number;
}

/** `{"questions":[{"title":"Which colour?","options":["Red","Green","Blue"]}]}` */
function askFrom(payload: Payload): Question | null {
	if (typeof payload.arguments !== 'string') return null;
	try {
		const args = JSON.parse(payload.arguments) as {
			questions?: Array<{ id?: unknown; title?: unknown; options?: unknown[] }>;
		};
		const first = args.questions?.[0];
		if (typeof first?.title !== 'string' || !first.title) return null;
		const options = (first.options ?? []).filter((o): o is string => typeof o === 'string');
		return {
			ask: { question: first.title, options },
			id: typeof first.id === 'string' ? first.id : null,
			count: args.questions?.length ?? 1
		};
	} catch {
		return null;
	}
}

const QUESTION_REPLY =
	/^<send_user_message_question_reply>([\s\S]*)<\/send_user_message_question_reply>$/;

/**
 * The calls whose question a reply answers.
 *
 * codex 0.155 records the answer to a parked question as a user message of
 * its own, naming the question as `[tool, call_id, index]`:
 * `<send_user_message_question_reply>[{"answer":"Red","questionItemId":
 * "[\"request_user_input_async\",\"call_1\",0]"}]</send_user_message_question_reply>`.
 * Being one lone wrapper it is hidden as scaffolding, so without this the
 * question it answers stayed "pending" for as long as it was in the window.
 * Only index 0 counts: `askFrom` offers a call's first question alone.
 */
function answeredCalls(text: string): string[] {
	const reply = QUESTION_REPLY.exec(text.trim());
	if (!reply) return [];
	let items: unknown;
	try {
		items = JSON.parse(reply[1]);
	} catch {
		return [];
	}
	if (!Array.isArray(items)) return [];
	return items.flatMap((item: unknown) => {
		if (typeof item !== 'object' || item === null || !('questionItemId' in item)) return [];
		const id = item.questionItemId;
		if (typeof id !== 'string') return [];
		let parts: unknown;
		try {
			parts = JSON.parse(id);
		} catch {
			return [];
		}
		if (!Array.isArray(parts)) return [];
		const [, callId, index] = parts;
		return typeof callId === 'string' && index === 0 ? [callId] : [];
	});
}

// The async tool can acknowledge a question before the user answers it.
// Answers are keyed by question id, and only the first question is on the card:
// without an id, a call asking several cannot say which one was answered.
function hasAnswers(output: unknown, { id, count }: Question): boolean {
	try {
		const value = typeof output === 'string' ? JSON.parse(output) : output;
		const answers = value?.answers;
		if (!answers || typeof answers !== 'object') return false;
		const entries: unknown[] =
			id !== null ? [answers[id]] : count === 1 ? Object.values(answers) : [];
		return entries.some(
			(entry) =>
				!!entry &&
				typeof entry === 'object' &&
				'answers' in entry &&
				Array.isArray(entry.answers) &&
				entry.answers.some((a) => typeof a === 'string' && a.trim())
		);
	} catch {
		return false;
	}
}

const INLINE_IMAGE = /^data:image\/(?:png|jpeg|webp|gif|avif|bmp);base64,[a-z0-9+/]+={0,2}$/i;
const MAX_IMAGE_CHARS = 6_000_000;

function toolInput(payload: Payload): Record<string, unknown> | null {
	if (Array.isArray(payload.action?.command)) return { command: payload.action.command.join(' ') };
	if (typeof payload.input === 'string') return { input: payload.input };
	if (typeof payload.arguments !== 'string') return null;
	try {
		const args = JSON.parse(payload.arguments);
		if (args && typeof args === 'object' && !Array.isArray(args)) return args;
	} catch {
		// Older calls can carry a plain command instead of JSON.
	}
	return { input: payload.arguments };
}

function summarise(args: Record<string, unknown> | null): string {
	if (!args) return '';
	const named =
		args.cmd ?? args.command ?? args.path ?? args.file_path ?? args.query ?? args.description;
	const first = named ?? args.input;
	const text = Array.isArray(first) ? first.join(' ') : typeof first === 'string' ? first : '';
	// Only free-form input is wrapped: a named argument mentioning `cmd:` is what was run.
	const wrapped = named == null ? wrappedCommand(text) : null;
	return (wrapped ?? text).slice(0, 80).replace(/\s+/g, ' ').trim();
}

/**
 * Custom exec wraps the command in JavaScript; the complete source stays in the
 * disclosure. Only the quote that opened the string can close it, and the
 * closing one is not required: the slice can cut a long command off.
 */
function wrappedCommand(source: string): string | null {
	const match = /\bcmd["']?\s*:\s*(["'`])((?:\\.|(?!\1)[^\\\n])+)/.exec(source.slice(0, 512));
	return match ? match[2].replace(/\\(["'`\\])/g, '$1') : null;
}

/**
 * codex rollout transcripts: `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`,
 * one `{type:"response_item", payload:{…}}` per line.
 *
 * `developer` messages are harness scaffolding (instructions, environment
 * context) and never rendered; `reasoning` payloads carry encrypted content
 * and are skipped too.
 */
/** Codex keeps its state under CODEX_HOME, `~/.codex` by default. */
function sessionsDir(): string {
	return join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions');
}

async function exists(path: string): Promise<boolean> {
	try {
		await access(path);
		return true;
	} catch {
		return false;
	}
}

/**
 * Newest day first: the pane is live, so its rollout is almost always in
 * today's directory, and a session tree can hold years of days.
 */
async function subdirsNewestFirst(dir: string): Promise<string[]> {
	try {
		return (await readdir(dir, { withFileTypes: true }))
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name)
			.sort()
			.reverse();
	} catch {
		return [];
	}
}

export const codexAdapter: Adapter = {
	async resolve(sessionId: string): Promise<string | null> {
		// Older herdr integrations reported the rollout's absolute path; the
		// current one (v8) reports the session id, like Claude's, and the
		// file is `sessions/YYYY/MM/DD/rollout-<timestamp>-<id>.jsonl`.
		if (sessionId.startsWith('/')) return (await exists(sessionId)) ? sessionId : null;
		if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return null;

		const root = sessionsDir();
		const suffix = `-${sessionId}.jsonl`;
		for (const year of await subdirsNewestFirst(root)) {
			for (const month of await subdirsNewestFirst(join(root, year))) {
				for (const day of await subdirsNewestFirst(join(root, year, month))) {
					const dir = join(root, year, month, day);
					let names: string[];
					try {
						names = await readdir(dir);
					} catch {
						continue;
					}
					const hit = names.find((name) => name.startsWith('rollout-') && name.endsWith(suffix));
					if (hit) return join(dir, hit);
				}
			}
		}
		return null;
	},

	parse(jsonl: string): Message[] {
		const messages: Message[] = [];
		const pending = new Map<string, Extract<Block, { kind: 'tool' }>>();
		/** Each question asked, by its call, so a later reply can retire it. */
		const asked = new Map<string, Question & { message: Message }>();
		for (const line of jsonl.split('\n')) {
			if (!line.trim()) continue;

			let parsed: unknown;
			try {
				parsed = JSON.parse(line);
			} catch {
				continue;
			}
			// Same guard as the Claude adapter: `null` is JSON, and `.type` on it throws.
			if (parsed === null || typeof parsed !== 'object') continue;
			const entry = parsed as Entry;
			if (entry.type !== 'response_item') continue;
			const payload = entry.payload;
			if (!payload) continue;
			const at = Date.parse(entry.timestamp ?? '') || 0;

			if (payload.type === 'message') {
				const role = payload.role;
				if (role !== 'user' && role !== 'assistant') continue; // developer = scaffolding
				if (!Array.isArray(payload.content)) continue;
				const text = payload.content
					.filter((b) => b?.type && TEXT_TYPES.has(b.type) && typeof b.text === 'string')
					.map((b) => b.text as string)
					.join('\n\n');
				if (role === 'user' && payload.content.some((b) => b?.type === 'input_image')) {
					const blocks: Block[] = [];
					for (const part of payload.content) {
						if (part?.type === 'input_image') {
							const src = part.image_url;
							if (typeof src === 'string' && INLINE_IMAGE.test(src)) {
								blocks.push({ kind: 'image', src, caption: '' });
							} else {
								blocks.push({ kind: 'text', text: '[Image unavailable]' });
							}
						} else if (part?.type && TEXT_TYPES.has(part.type) && typeof part.text === 'string') {
							if (!/^<\/?image(?:\s[^>]*)?>$/i.test(part.text.trim()))
								blocks.push({ kind: 'text', text: part.text });
						}
					}
					messages.push(fromBlocks(role, blocks, undefined, at));
					continue;
				}
				if (role === 'user') {
					for (const callId of answeredCalls(text)) {
						const question = asked.get(callId);
						if (question) delete question.message.ask;
					}
				}
				if (!text.trim() || (role === 'user' && isInjectedContext(text))) continue;
				messages.push(
					role === 'assistant'
						? fromBlocks(role, [{ kind: 'text', text }], undefined, at)
						: { role, text, tools: [], ...(at ? { at } : {}) }
				);
				continue;
			}

			if (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') {
				const id = payload.call_id;
				if (!id) continue;
				const question = asked.get(id);
				if (question && hasAnswers(payload.output, question)) {
					delete question.message.ask;
				}
				const tool = pending.get(id);
				if (!tool) continue; // The call may be outside the tail we read.
				const result = toResult({ content: payload.output });
				result.isError = /^Process exited with code -?[1-9]\d*$/m.test(result.text);
				tool.result = result;
				pending.delete(id);
				continue;
			}
			if (
				payload.type !== 'function_call' &&
				payload.type !== 'local_shell_call' &&
				payload.type !== 'custom_tool_call'
			)
				continue;

			const name =
				typeof payload.name === 'string'
					? payload.name
					: payload.action?.command
						? 'shell'
						: 'tool';
			const question = /request_user_input/.test(name) ? askFrom(payload) : null;
			const ask = question?.ask;
			const input = toolInput(payload);
			const summary = ask?.question ?? summarise(input);
			const tool: Extract<Block, { kind: 'tool' }> = {
				kind: 'tool',
				name,
				summary,
				input,
				result: null,
				diffs: []
			};
			if (payload.call_id) pending.set(payload.call_id, tool);
			const last = messages.at(-1);
			if (ask || last?.role !== 'assistant' || !last.blocks || last.ask) {
				const message = fromBlocks('assistant', [tool], ask, at);
				if (question && payload.call_id) asked.set(payload.call_id, { ...question, message });
				messages.push(message);
			} else {
				last.blocks.push(tool);
				last.tools.push({ name, summary });
			}
		}
		// The image budget goes to the newest pictures: paging back through
		// history must not turn the photo just sent into a placeholder.
		let imageBudget = MAX_IMAGE_CHARS;
		for (let i = messages.length - 1; i >= 0; i--) {
			const m = messages[i];
			if (!m.blocks?.some((b) => b.kind === 'image')) continue;
			let dropped = false;
			const blocks = m.blocks.map((b): Block => {
				if (b.kind !== 'image') return b;
				if (b.src.length <= imageBudget) {
					imageBudget -= b.src.length;
					return b;
				}
				dropped = true;
				return { kind: 'text', text: '[Image unavailable]' };
			});
			if (dropped) messages[i] = { ...m, ...fromBlocks(m.role, blocks, m.ask, m.at) };
		}
		return messages;
	}
};
