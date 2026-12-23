import { pickerIdentity } from '#lib/picker-shortcut.js';
import { createHash } from 'node:crypto';
import { error, json } from '@sveltejs/kit';
import {
	promptAgent,
	rawAgent,
	readVisible,
	sendKeys,
	sendText,
	settleAfterAnswer
} from '#lib/server/herdr/index.js';
import {
	asyncQuestionKey,
	findPendingAsk,
	keysForOption,
	parsePicker,
	type Picker
} from '#lib/server/picker.js';
import { adapterFor } from '#lib/server/transcript/index.js';
import { resolveLocalTranscript } from '#lib/server/transcript/resolve.js';
import { parsePane } from '#lib/server/herdr/address.js';
import {
	ensureConnection,
	remoteQuestionLines,
	remoteTranscriptTail
} from '#lib/server/herdr/connections.js';
import {
	readQuestionLines,
	readTranscriptTail,
	DEFAULT_TAIL_BYTES
} from '#lib/server/transcript/tail.js';
import { fingerprint, trace, tracing } from '#lib/server/trace.js';
import type { RequestHandler } from './$types';

const MAX_TEXT = 2000;
// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * A transcript question belongs to the same immutable source as every subsequent key.
 * `visible` is the screen just read: a question codex has parked is looked
 * for further back only while the screen says one is (`findPendingAsk`).
 */
async function transcriptAsk(
	paneId: string,
	scope: string,
	visible: string
): Promise<Picker | null> {
	const raw = await rawAgent(paneId, scope);
	if (!raw) return null;
	const harness = String(raw.agent ?? '');
	// OMP's transcript has no live highlight: never guess relative arrows from it.
	if (harness === 'omp') return null;
	const sessionId = (raw.agent_session as { value?: string } | undefined)?.value;
	const { machineId } = parsePane(paneId);
	const adapter = adapterFor(harness, { remote: Boolean(machineId) });
	if (!sessionId || !adapter) return null;
	const further = (read: () => Promise<string | null>) => async () => {
		if (harness !== 'codex') return null;
		const lines = await read();
		return lines === null ? null : adapter.parse(lines);
	};
	if (machineId) {
		const connection = await ensureConnection(machineId);
		if (!connection) return null;
		if (connection.client.sourceScope !== scope) throw error(409, 'the pane target changed');
		const transcript = await remoteTranscriptTail(
			connection.machine,
			harness,
			sessionId,
			DEFAULT_TAIL_BYTES
		);
		if (transcript === null) return null;
		return findPendingAsk(
			adapter.parse(transcript),
			visible,
			further(() => remoteQuestionLines(connection.machine, harness, sessionId))
		);
	}
	const path = await resolveLocalTranscript(adapter, paneId, harness, sessionId);
	if (!path) return null;
	return findPendingAsk(
		adapter.parse((await readTranscriptTail(path)).text),
		visible,
		further(() => readQuestionLines(path))
	);
}

/** Opening a collapsed question is navigation, not permission to answer what it reveals. */
async function openAsyncQuestion(
	paneId: string,
	scope: string
): Promise<{ picker: Picker; screen: string } | null> {
	const key = asyncQuestionKey(await readVisible(paneId, scope));
	if (!key) return null;
	await sendKeys(paneId, [key], scope);
	for (let attempt = 0; attempt < 3; attempt++) {
		await new Promise((r) => setTimeout(r, 400));
		const screen = await readVisible(paneId, scope);
		const opened = parsePicker(screen);
		if (opened) return { picker: opened, screen };
	}
	throw error(409, "codex's question opened but could not be read — answer it in terminal view");
}

/** A unique wrapped prefix is a rendering difference, never a match between two answers. */
function rowFor(picker: Picker, label: string) {
	const exact = picker.options.filter((option) => option.label === label);
	if (exact.length === 1) return exact[0];
	if (exact.length > 1) return undefined;
	const prefixes = picker.options.filter(
		(option) => option.label.length >= 12 && label.startsWith(option.label)
	);
	return prefixes.length === 1 ? prefixes[0] : undefined;
}

/** Every character but whitespace, in order: a wrapped question reads as the one it came from. */
const squash = (text: string) => text.replace(/\s+/g, '');

function sameOpenedQuestion(original: Picker, opened: Picker, screen: string): boolean {
	if (!original.question || !opened.question || original.multi !== opened.multi) return false;
	// A question too long for one row wraps, and the parsed picker keeps one
	// row of it (the one with the "?"). So the whole question must be on the
	// opened screen, and the row read as the question must be part of it.
	const asked = squash(original.question);
	if (!squash(screen).includes(asked) || !asked.includes(squash(opened.question))) return false;
	const matched = original.options.map((option) => rowFor(opened, option.label));
	if (matched.some((row) => row === undefined)) return false;
	const ids = new Set(matched.map((row) => row!.index));
	if (ids.size !== original.options.length) return false;
	// Codex adds its own free-text row when opening; unrelated extra options are not equivalent.
	return opened.options
		.filter((option) => !ids.has(option.index))
		.every((option) => option.writeIn || /^Other \(write an answer\)$/i.test(option.label));
}

function isBlocked(cause: unknown): boolean {
	if (!(cause instanceof Error)) return false;
	return (
		(cause as { code?: unknown }).code === 'agent_blocked' ||
		/requires interactive input/.test(cause.message)
	);
}

/**
 * The tab strip Claude Code draws over a set of questions, from the screen
 * itself: `←  ☐ Fruit  ☒ Drink  ✔ Submit  →`. Not from the picker's context,
 * which keeps six lines: the review of three answers pushes the strip out of
 * it. The arrows and the closing Submit tab are part of the shape, so a ticked
 * box in some other text on screen (a todo list in a permission prompt) is not
 * a strip.
 */
function questionTabs(screen: string): { tabs: string; ticked: number } | null {
	const strip = screen
		.split('\n')
		.map((line) => line.trim())
		.findLast((line) => /^←\s.*[☐☒].*✔\s+Submit\s+→$/.test(line));
	if (!strip) return null;
	return {
		tabs: strip.replace(/[☐☒]/g, '').replace(/\s+/g, ' '),
		ticked: (strip.match(/☒/g) ?? []).length
	};
}

/**
 * Claude Code asks several questions as one set. Answering one ticks its tab
 * (`☒`) and shows the next. The same strip with one more tab ticked is that
 * answer recorded, not some other dialog: a permission prompt has no strip, so
 * it stays unconfirmed. Nothing here sends a key.
 */
function advancedInSet(before: string, after: string): boolean {
	const [was, now] = [questionTabs(before), questionTabs(after)];
	return was !== null && now !== null && was.tabs === now.tabs && now.ticked > was.ticked;
}

export const POST: RequestHandler = async (event) => {
	const started = performance.now();
	const steps: [string, number][] = [];
	const step = (name: string) => steps.push([name, Math.round(performance.now() - started)]);
	try {
		const response = await answerRoute(event, step);
		trace('answer', {
			pane: event.params.pane,
			steps,
			status: response.status,
			// The outcome only: the body can carry what the user typed.
			outcome: tracing()
				? await response
						.clone()
						.json()
						.then((body: { outcome?: unknown }) => body?.outcome)
						.catch(() => null)
				: undefined,
			totalMs: Math.round(performance.now() - started)
		});
		return response;
	} catch (cause) {
		trace('answer', {
			pane: event.params.pane,
			steps,
			status: (cause as { status?: number } | null)?.status ?? 500,
			error: (cause as { body?: { message?: string } } | null)?.body?.message ?? String(cause),
			totalMs: Math.round(performance.now() - started)
		});
		throw cause;
	}
};

async function answerRoute(
	{ params, request }: Parameters<RequestHandler>[0],
	step: (name: string) => void
): Promise<Response> {
	let input: unknown;
	try {
		input = await request.json();
	} catch {
		throw error(400, 'invalid JSON');
	}
	if (!input || typeof input !== 'object' || Array.isArray(input))
		throw error(400, 'an answer object is required');
	const body = input as {
		index?: number;
		submit?: boolean;
		dialog?: unknown;
		dialogHash?: unknown;
		scope?: unknown;
		text?: unknown;
	};
	const { submit, text, dialog, dialogHash } = body;
	if (body.index !== undefined && (!Number.isSafeInteger(body.index) || body.index < 1))
		throw error(400, 'a positive integer index is required');
	if (submit !== undefined && typeof submit !== 'boolean') throw error(400, 'invalid submit');
	if (dialog !== undefined && typeof dialog !== 'string') throw error(400, 'invalid dialog');
	if (
		dialogHash !== undefined &&
		(typeof dialogHash !== 'string' || !/^[a-f0-9]{64}$/.test(dialogHash))
	)
		throw error(400, 'invalid dialog fingerprint');
	if (body.scope !== undefined && typeof body.scope !== 'string')
		throw error(400, 'invalid target scope');
	if (parsePane(params.pane).machineId && typeof body.scope !== 'string')
		throw error(400, 'remote answer scope required');
	const scope = typeof body.scope === 'string' ? body.scope : '';
	const read = () => readVisible(params.pane, scope);
	const send = (keys: string[]) => sendKeys(params.pane, keys, scope);
	const settle = () => new Promise((r) => setTimeout(r, 500));
	let index = body.index;
	if (typeof index !== 'number' && submit !== true) throw error(400, 'index or submit required');

	// Kept as text too: a question set is recognised by its tab strip, which the
	// parsed picker does not always carry.
	let shown = await read();
	step('read');
	let picker = parsePicker(shown) ?? (await transcriptAsk(params.pane, scope, shown));
	if (tracing()) step(parsePicker(shown) ? 'picker:screen' : 'picker:transcript');
	if (!picker) throw error(409, 'no picker on screen');
	if (tracing()) step(`asked:${fingerprint(pickerIdentity(picker))}:${picker.answer ?? 'keys'}`);
	if (
		(dialog !== undefined && dialog !== pickerIdentity(picker)) ||
		(dialogHash !== undefined &&
			dialogHash !== createHash('sha256').update(pickerIdentity(picker)).digest('hex'))
	)
		throw error(409, 'the question changed before the answer could be sent');
	const sameDialog = (a: Picker, b: Picker) => pickerIdentity(a) === pickerIdentity(b);

	if (picker.answer === 'text') {
		if (typeof index !== 'number') throw error(400, 'index is required');
		const wanted = picker.options.find((option) => option.index === index);
		if (!wanted) throw error(409, `option ${index} is not on screen`);
		const opened = await openAsyncQuestion(params.pane, scope);
		step(opened ? 'opened' : 'not-opened');
		if (opened) {
			if (!sameOpenedQuestion(picker, opened.picker, opened.screen))
				throw error(409, 'the question changed when its dialog was opened');
			const row = rowFor(opened.picker, wanted.label);
			if (!row) throw error(409, 'the question on screen does not offer that answer');
			picker = opened.picker;
			index = row.index;
			// Read inside `openAsyncQuestion`; codex draws no tab strip to keep.
			shown = '';
		}
	}

	if (picker.answer === 'text') {
		const wanted = picker.options.find((option) => option.index === index);
		if (!wanted) throw error(409, `option ${index} is not on screen`);
		try {
			await promptAgent(params.pane, wanted.label, scope);
			step('prompted');
		} catch (cause) {
			if (!isBlocked(cause)) throw cause;
			throw error(
				409,
				'the agent is waiting on a dialog bordr cannot read — answer it in terminal view'
			);
		}
		let still: Picker | null = picker;
		for (let attempt = 0; attempt < 2 && still; attempt++) {
			await new Promise((r) => setTimeout(r, 1_500));
			still = await transcriptAsk(params.pane, scope, await read());
			step(still ? 'still-asked' : 'gone');
		}
		return json({ ok: true, chose: wanted.label, outcome: still ? 'unknown' : 'accepted' });
	}

	if (submit === true) {
		if (!picker.multi) throw error(409, 'not a multi-select picker');
		// Enter toggles on checkbox rows; only the unhighlighted Submit row submits.
		let submitted = false;
		for (let attempt = 0; attempt < 4; attempt++) {
			const current = parsePicker(await read());
			if (!current || !sameDialog(picker, current)) {
				if (submitted) return json({ ok: true, chose: 'submit', outcome: 'accepted' });
				throw error(409, 'the question changed before submission');
			}
			if (submitted) {
				await new Promise((r) => setTimeout(r, 800));
				continue;
			}
			const highlighted = current.options.find((option) => option.selected)?.index;
			if (highlighted === undefined) {
				submitted = true;
				await send(['enter']);
			} else {
				const maxBox = Math.max(
					...current.options
						.filter((option) => option.checked !== undefined)
						.map((option) => option.index)
				);
				await send(Array(Math.max(1, maxBox - highlighted + 1)).fill('down'));
			}
			await new Promise((r) => setTimeout(r, 800));
		}
		if (submitted) return json({ ok: true, chose: 'submit', outcome: 'unknown' });
		throw error(409, 'could not reach the Submit row — is a write-in option ticked?');
	}
	if (typeof index !== 'number') throw error(400, 'index is required');
	const wanted = picker.options.find((option) => option.index === index);
	if (!wanted) throw error(409, `option ${index} is not on screen`);

	if (wanted.writeIn) {
		if (typeof text !== 'string' || !text.trim())
			throw error(400, 'type an answer for that option first');
		if (text.length > MAX_TEXT) throw error(400, `at most ${MAX_TEXT} characters`);
		if (CONTROL.test(text)) throw error(400, 'control characters are not allowed');
		const from = picker.options.find((option) => option.selected)?.index;
		if (from === undefined) throw error(409, 'could not tell which row is highlighted');
		const distance = index - from;
		if (distance) await send(Array(Math.abs(distance)).fill(distance > 0 ? 'down' : 'up'));
		await settle();
		await sendText(params.pane, text, scope);
		await settle();
		await send(['enter']);
		await settle();
		let outcome: 'accepted' | 'unknown' = 'unknown';
		try {
			const after = parsePicker(await read());
			if (!after || !sameDialog(picker, after)) outcome = 'accepted';
		} catch {
			// Unreadable verification is not an invitation to resend the answer.
		}
		return json({ ok: true, chose: text, outcome });
	}

	const current = picker.options.find((option) => option.selected)?.index;
	// One confirmation, never a probe followed by Enter into an identical successor.
	await send(keysForOption(index, current, picker.numbered && current === undefined, picker.axis));
	step('keys');
	// The key is sent once. What follows only reads: the screen is watched until
	// it shows the answer landed (at once on a quick redraw, later on a slow one)
	// and then read a last time for the outcome. A checkbox tick leaves its
	// question up by design, so that is given only the old half second.
	// Looser than the dialog's identity, which the preview and context are part
	// of: Claude's preview follows the highlight, so the arrow half of an answer
	// redraws them while the question is the same one still.
	const asked = picker;
	const sameQuestion = (now: Picker) =>
		now.question === asked.question &&
		now.multi === asked.multi &&
		now.options.length === asked.options.length &&
		now.options.every((option, at) => {
			const was = asked.options[at];
			return option.index === was.index && option.label === was.label;
		});
	// The tick asked for: this question still, and its box now the other way.
	// A box in some other dialog at the same index is not it.
	const ticked = (now: Picker) => {
		const box = now.options.find((option) => option.index === index)?.checked;
		return (
			sameQuestion(now) &&
			typeof wanted.checked === 'boolean' &&
			typeof box === 'boolean' &&
			box !== wanted.checked
		);
	};
	await settleAfterAnswer(params.pane, asked.multi ? 500 : 2_000, scope, async () => {
		// No dialog, a different question (Claude asks several in one go) or the
		// tick asked for; a moved highlight is none of these.
		const now = parsePicker(await read());
		return !now || !sameQuestion(now) || ticked(now);
	});
	step('settled');
	let outcome: 'accepted' | 'unknown' = 'unknown';
	try {
		const afterText = await read();
		const after = parsePicker(afterText);
		if (!after || advancedInSet(shown, afterText) || ticked(after)) outcome = 'accepted';
	} catch {
		// A failed read leaves delivery unconfirmed, not automatically retried.
	}
	return json({ ok: true, chose: wanted.label, outcome });
}
