import { createHash } from 'node:crypto';
import { readScopeFor } from '#lib/server/state-store.js';
import { error } from '@sveltejs/kit';
import {
	clientFor,
	paneAsksSecret,
	rawAgent,
	rawPane,
	readPane,
	readVisible,
	toSummary,
	tabLabels,
	workspaceLabels
} from '#lib/server/herdr/index.js';
import { adapterFor, type Adapter } from '#lib/server/transcript/index.js';
import { agentCwd } from '#lib/server/transcript/cwd.js';
import { parsePane } from '#lib/server/herdr/address.js';
import { branchesFor } from '#lib/server/herdr/branches.js';
import { pullFor } from '#lib/server/herdr/pulls.js';
import {
	ensureConnection,
	remoteImages,
	remoteQuestionLines,
	remoteTranscriptTail
} from '#lib/server/herdr/connections.js';
import { withRemoteSentFiles } from '#lib/server/transcript/sent-files.js';
import { backfillBlocks } from '#lib/server/transcript/types.js';
import {
	DEFAULT_TAIL_BYTES,
	MAX_TAIL_BYTES,
	readQuestionLines,
	readTranscriptHead,
	readTranscriptTail
} from '#lib/server/transcript/tail.js';
import { listSubagents } from '#lib/server/transcript/subagents.js';
import { parseQueue, type QueuedPrompt } from '#lib/server/transcript/queue.js';
import { latestModel, parseModel } from '#lib/server/transcript/model.js';
import {
	findPendingAsk,
	menuFooter,
	parsePicker,
	sameOpenedQuestion,
	suggestionFrom
} from '#lib/server/picker.js';
import { piSessionEnded } from '#lib/server/transcript/pi.js';
import { resolveLocalTranscript } from '#lib/server/transcript/resolve.js';
import { extractStatusLines } from '#lib/server/status.js';
import { extractActivity } from '#lib/server/activity.js';
import { piScreenWorking, piTranscriptSettled, piStatusDiagnostic } from '#lib/server/pi-status.js';
import { stripAnsi } from '#lib/ansi.js';
import { cleanSnapshot, codexWelcome } from '#lib/server/snapshot.js';
import { fingerprint, trace, tracing } from '#lib/server/trace.js';
import { pickerIdentity } from '#lib/picker-shortcut.js';
import type { AgentDetail, Message } from '#lib/types.js';
import type { RequestHandler } from './$types';

type Degraded = AgentDetail['degraded'];

/** Rows of screen shipped to the phone; herdr panes here are ~110 rows tall. */
const MAX_SCREEN_ROWS = 160;

/**
 * Transcripts that parsed to nothing, logged once each. A transcript that
 * exists but yields no messages is the signature of a harness format change,
 * and the record types are the fastest clue to what changed.
 */
const reportedEmpty = new Set<string>();

function reportEmpty(path: string, harness: string, text: string): void {
	if (reportedEmpty.has(path)) return;
	reportedEmpty.add(path);
	const types = new Set<string>();
	for (const line of text.split('\n')) {
		if (!line.trim() || types.size >= 8) continue;
		try {
			const record: unknown = JSON.parse(line);
			if (record && typeof record === 'object' && 'type' in record) {
				types.add(String(record.type));
			}
		} catch {
			// a truncated line while the agent is mid-write — not a record type
		}
	}
	console.warn(
		`bordr: ${harness} transcript ${path} parsed to no messages; record types seen: ${[...types].join(', ') || 'none'}`
	);
}

/**
 * The reason each rung fell through, ready to display. Every rung has a
 * different remedy, so the screen must say which one it hit rather than
 * "no adapter" for all of them.
 */
function explain(degraded: Degraded, harness: string, reason?: string): string | null {
	switch (degraded) {
		case 'none':
			return null;
		case 'no-adapter':
			return `No transcript adapter for ${harness} yet; showing the terminal instead.`;
		case 'no-session':
			return (
				reason ??
				`herdr reported no session for this pane, so the transcript cannot be found. Run \`herdr integration install ${harness}\` and restart the agent; showing the terminal instead.`
			);
		case 'stale-session':
			return `Herdr reported an OMP session that has already shut down; showing the live terminal instead of the wrong chat.`;
		case 'unreadable':
			return `The transcript file could not be read (${reason ?? 'unknown error'}); showing the terminal instead.`;
		case 'empty':
			return `The transcript parsed to nothing, which usually means a newer ${harness} format; showing the terminal instead.`;
		default:
			return degraded satisfies never;
	}
}

// Tool output can fill a whole Codex window with just the last reply.
// Try once more below the first manual history step (4 MiB). `messages` is what
// to show; `askable` is the first read's, which is all the answer route reads.
async function conversationWindow(
	adapter: Adapter,
	agent: string,
	bytes: number,
	read: (size: number) => Promise<{ text: string; partial: boolean } | null>
) {
	const first = await read(bytes);
	if (!first) return null;
	const messages = adapter.parse(first.text);
	if (
		agent === 'codex' &&
		bytes === DEFAULT_TAIL_BYTES &&
		first.partial &&
		messages.filter((m) => m.role === 'user').length < 3
	) {
		// The wider read is extra: whatever goes wrong with it, the first stands.
		try {
			const wider = await read(3 * DEFAULT_TAIL_BYTES);
			// The first read can already reach further back than asked (the tail
			// reader grows until it has whole lines), so keep whichever holds more.
			// The wider one can grow too: at the first manual step (4 MiB) or past
			// it, "Load earlier" would then show less than was already on screen.
			if (
				wider &&
				wider.text.length > first.text.length &&
				Buffer.byteLength(wider.text) < 4 * DEFAULT_TAIL_BYTES
			)
				return { ...wider, messages: adapter.parse(wider.text), askable: messages };
		} catch (e) {
			// The code or name only: an error's message can quote the transcript.
			const cause = e instanceof Error ? ('code' in e ? String(e.code) : e.name) : typeof e;
			console.warn(`bordr: could not widen a ${agent} conversation: ${cause}`);
		}
	}
	return { ...first, messages, askable: messages };
}

export const GET: RequestHandler = async ({ params, url, request }) => {
	// Widened by the reader paging back through history. A junk value must
	// fall back to the default rather than reading zero bytes and rendering
	// an empty conversation.
	const requested = Number(url.searchParams.get('bytes'));
	const windowBytes =
		Number.isFinite(requested) && requested > 0
			? Math.min(requested, MAX_TAIL_BYTES)
			: DEFAULT_TAIL_BYTES;

	const started = performance.now();
	let raw: Awaited<ReturnType<typeof rawAgent>>;
	let visible: string;
	let summary: ReturnType<typeof toSummary>;
	try {
		raw = await rawAgent(params.pane);
		if (!raw) {
			// A pane with no agent is a shell, not a mistake. It has a screen
			// and takes keys; it has no transcript, status or picker, and the
			// degraded path below already says exactly that. 404ing here made
			// every non-agent pane unopenable.
			const pane = await rawPane(params.pane);
			if (!pane) throw error(404, `no pane ${params.pane}`);
			raw = pane;
		}
		const herdr = await clientFor(parsePane(params.pane).machineId);
		const [workspaces, tabs] = await Promise.all([workspaceLabels(herdr), tabLabels(herdr)]);
		summary = toSummary(raw, workspaces, tabs);
		visible = await readVisible(summary.paneId);
	} catch (e) {
		// A socket error is a plain Error, which SvelteKit renders as a bare
		// "Internal Error"; the phone should see why instead.
		if (e instanceof Error && !('status' in e)) {
			throw error(503, `herdr is not reachable: ${e.message}`);
		}
		throw e;
	}
	// Not gated on status: blocked covers agent questions and permission
	// prompts, but slash-command selectors (/model and friends) sit in
	// status 'unknown' (herdr's model_picker_menu rule) yet are equally
	// tappable. Any picker on screen is answerable.
	const screenAt = performance.now();
	const picker = parsePicker(visible);

	/**
	 * Claude Code's ghost prompt, when it is offering one.
	 *
	 * Costs a second screen read, so it is gated hard: only when the agent is
	 * waiting for input and nothing else is on screen. A busy pane repaints
	 * constantly and has no input box to read anyway.
	 *
	 * Read separately rather than switching the main read to ANSI: every other
	 * parser here expects herdr's own plain-text rendering, and re-deriving it
	 * by stripping escapes would risk changing what they see.
	 */
	/**
	 * The same screen again, with its colour.
	 *
	 * Read separately rather than switching the main read to ANSI: every other
	 * parser here expects herdr's own plain-text rendering, and re-deriving it
	 * by stripping escapes would risk changing what they see. One extra read
	 * on a local socket is a few milliseconds.
	 */
	let ansiVisible = '';
	try {
		ansiVisible = await readPane(summary.paneId, { source: 'visible', ansi: true });
	} catch {
		// A failed read costs the colour and the ghost prompt, not the page.
	}

	// Claude Code's ghost prompt, when it is offering one. Only when the agent
	// is waiting for input and nothing else is on screen: a busy pane repaints
	// constantly and has no input box to read anyway.
	let suggestion: string | null = null;

	const sessionId = (raw.agent_session as { value?: string } | undefined)?.value;
	// A remote pane's transcript names files on its own machine, never this one.
	const adapter = adapterFor(summary.agent, { remote: parsePane(params.pane).machineId !== '' });

	let messages: Message[] = [];
	/** Where a question card may come from: one found only by the wider read cannot be answered. */
	let askable: Message[] = [];
	let degraded: Degraded = 'none';
	let reason: string | undefined;
	let hasMore = false;
	/** Where the agent is working, when its transcript says. '' falls back to the pane. */
	let workingDir = '';
	let subagents: Awaited<ReturnType<typeof listSubagents>> = [];
	/** What the harness says about prompts it has queued; empty when it says nothing. */
	let queue: QueuedPrompt[] = [];
	/** The model the harness recorded; '' when its transcript never said. */
	let model = '';
	/** codex only: the transcript's question lines from further back than the window. */
	let furtherQuestions: (() => Promise<string | null>) | null = null;

	if (!adapter) {
		degraded = 'no-adapter';
	} else if (!sessionId) {
		degraded = 'no-session';
		// herdr-core has no integration to install: bordr looks the session up
		// from the agent's process, and a new agent writes its record late.
		if ('core_status' in raw)
			reason = `bordr has not found this ${summary.agent} session yet; it looks again on the next refresh. Showing the terminal instead.`;
	} else {
		// A pane on another machine keeps its transcript on THAT machine, so
		// the file is read over the same SSH connection the forward uses
		// rather than looked for on this disk.
		const { machineId } = parsePane(params.pane);
		if (machineId) {
			try {
				const connection = await ensureConnection(machineId);
				if (connection && summary.agent === 'codex')
					furtherQuestions = () =>
						remoteQuestionLines(connection.machine, summary.agent, sessionId);
				const tail = connection
					? await conversationWindow(adapter, summary.agent, windowBytes, async (size) => {
							const text = await remoteTranscriptTail(
								connection.machine,
								summary.agent,
								sessionId,
								size
							);
							return text === null ? null : { text, partial: Buffer.byteLength(text) >= size };
						})
					: null;
				if (!tail) {
					degraded = 'no-session';
					reason = `The transcript for this pane lives on ${connection?.machine.label ?? machineId}; bordr could not read it over ssh. Its screen is shown instead.`;
				} else {
					const remote = tail.text;
					if (summary.agent === 'omp' && piSessionEnded(remote)) {
						degraded = 'stale-session';
					} else {
						messages = tail.messages;
						askable = tail.askable;
						// Pictures the agent sent are on that machine too, so they
						// are fetched from it; adapterFor never reads this disk for them.
						if (connection)
							messages = await withRemoteSentFiles(messages, (paths, max) =>
								remoteImages(connection.machine, paths, max)
							);
						queue = parseQueue(remote);
						model = parseModel(remote);
						workingDir = agentCwd(remote);
						if (!workingDir && connection)
							workingDir = agentCwd(
								(await remoteTranscriptTail(
									connection.machine,
									summary.agent,
									sessionId,
									64 * 1024,
									true
								)) ?? '',
								Infinity
							);
						hasMore = tail.partial;
						if (messages.length === 0 && !(summary.agent === 'codex' && tail.partial))
							degraded = 'empty';
					}
				}
			} catch (e) {
				degraded = 'unreadable';
				reason = e instanceof Error ? e.message : String(e);
			}
		} else {
			const path = await resolveLocalTranscript(adapter, summary.paneId, summary.agent, sessionId);
			if (!path) {
				// herdr named a session, so the contract message ("reported no
				// session") would be untrue here — the file is what is missing.
				degraded = 'no-session';
				reason = `herdr reported a session for this pane but its transcript file was not found. Run \`herdr integration install ${summary.agent}\` and restart the agent; showing the terminal instead.`;
			} else {
				if (summary.agent === 'codex') furtherQuestions = () => readQuestionLines(path);
				try {
					const tail = await conversationWindow(adapter, summary.agent, windowBytes, (size) =>
						readTranscriptTail(path, size)
					);
					if (!tail) throw new Error('Transcript unavailable');
					// The sub-agents live beside this file, so its path is what finds
					// them. Local branch only: a remote pane's transcript is on that
					// machine and its children are with it.
					//
					// The tail goes with it: a direct child's Task result is written
					// into THIS transcript, and that is how bordr knows which of them
					// have finished rather than guessing from a timer.
					subagents = await listSubagents(path, tail.text);
					if (summary.agent === 'omp' && piSessionEnded(tail.text)) {
						degraded = 'stale-session';
					} else {
						messages = tail.messages;
						askable = tail.askable;
						queue = parseQueue(tail.text);
						model = await latestModel(path);
						workingDir = agentCwd(tail.text);
						if (!workingDir)
							workingDir = agentCwd(await readTranscriptHead(path, 64 * 1024), Infinity);
						hasMore = tail.partial;
						// A whole transcript that parses to nothing is a format we no
						// longer understand; a partial window with nothing in it is
						// just a window full of tool output, and paging back may help.
						if (messages.length === 0 && !tail.partial) {
							degraded = 'empty';
							reportEmpty(path, summary.agent, tail.text);
						}
					}
				} catch (e) {
					degraded = 'unreadable';
					reason = e instanceof Error ? e.message : String(e);
				}
			}
		}
	}

	if (degraded !== 'none') {
		// Through backfillBlocks like every other message: this path builds a
		// Message by hand rather than through an adapter, and a message with no
		// `blocks` renders as an empty bubble — the snapshot, which is the whole
		// point of the degraded path, vanished.
		const text = cleanSnapshot(visible);
		if (
			summary.agent === 'codex' &&
			summary.status === 'idle' &&
			degraded === 'no-session' &&
			!sessionId &&
			codexWelcome(text)
		) {
			reason = 'Codex is ready.';
		} else {
			messages = [backfillBlocks({ role: 'assistant', text, tools: [] })];
		}
		hasMore = false;
	}

	// The status footer renders in the header for everyone; cleanSnapshot
	// strips it from snapshot bodies so it never shows twice.
	// What the harness says it is doing right now — its verb, elapsed time,
	// tokens and tip. Painted in place on the screen, never written to the
	// transcript, so this is the only place it can come from.
	const activity = extractActivity(visible);

	// OMP extension widgets allow ten logical rows, and each is an ordinary
	// Text component that can wrap into several physical rows. Keep enough for
	// the whole widget plus extension hook statuses at narrow terminal widths.
	const statusLines = extractStatusLines(visible, 32);

	/**
	 * The same lines with their SGR colour, for the header.
	 *
	 * Matched by content rather than re-running the scrape over ANSI: the
	 * extractor's own guards (a leading box-drawing character disqualifies a
	 * line) would never fire against text that starts with an escape
	 * sequence, and box borders would start being reported as status lines.
	 * Falls back to the plain line whenever the match fails.
	 */
	const ansiRows = ansiVisible.split('\n');
	const plainRows = ansiRows.map((row) =>
		stripAnsi(row)
			.trim()
			.replace(/\s{2,}/g, '  ')
	);
	const statusAnsi = statusLines.map((line) => {
		const at = plainRows.indexOf(line);
		return at >= 0 ? ansiRows[at].trim() : line;
	});

	// The pane's screen, for driving a TUI from the keypad: every non-blank
	// row, minus the footer already in the header. A tail of eighteen rows
	// cut Claude Code's /config panel off above the highlighted row, and
	// six of the eighteen were the status footer. Capped at a tall pane.
	const status = new Set(statusLines.map((l) => l.trim()));
	const screenTail = visible
		.split('\n')
		.filter((l) => l.trim() !== '' && !status.has(l.trim().replace(/\s{2,}/g, '  ')))
		.slice(-MAX_SCREEN_ROWS)
		.join('\n');

	// Where the agent actually is, falling back to the pane when its transcript
	// never said — a shell pane has no transcript at all — and the git state of
	// that directory. Read where the pane LIVES: a remote pane's repository is
	// on that machine, not this disk. One directory, and branchesFor caches for
	// a minute, so a poll costs nothing between checkouts.
	const cwd = workingDir || summary.cwd;
	const { machineId: gitMachineId } = parsePane(params.pane);
	const gitMachine = gitMachineId
		? ((await ensureConnection(gitMachineId))?.machine ?? null)
		: null;
	const git =
		gitMachineId && !gitMachine
			? undefined // unreachable machine: no branch is honest, a stale one is not
			: (await branchesFor(gitMachine, [cwd])).get(cwd);

	const transcriptPicker =
		summary.agent === 'omp' || !adapter
			? null
			: await findPendingAsk(degraded === 'none' ? askable : [], visible, async () => {
					// Unreadable is the same as nothing found: the screen still shows the question.
					const lines = furtherQuestions ? await furtherQuestions().catch(() => null) : null;
					return lines === null ? null : adapter.parse(lines);
				});
	if (picker && transcriptPicker?.question && sameOpenedQuestion(transcriptPicker, picker, visible))
		picker.openedFrom = {
			question: transcriptPicker.question,
			answers: transcriptPicker.options.map((o) => o.label)
		};
	const effectivePicker = picker ?? transcriptPicker;
	const builtAt = performance.now();
	const reportedStatus =
		effectivePicker && summary.status !== 'blocked' ? 'blocked' : summary.status;
	const effectiveStatus = reportedStatus;
	if (!effectivePicker && (effectiveStatus === 'idle' || effectiveStatus === 'done')) {
		suggestion = suggestionFrom(ansiVisible);
	}

	// Whether it is asking for a password, so the composer can hide what is typed.
	const secret = await paneAsksSecret(params.pane, visible).catch(() => false);

	const payload = {
		...summary,
		secret,
		// The agent's directory wins over the pane's for everything the detail
		// view shows; `paneCwd` keeps the shell's, which is what a key sent to
		// the terminal would actually run in.
		cwd,
		paneCwd: summary.cwd,
		branch: git?.branch ?? '',
		ahead: git?.ahead ?? 0,
		behind: git?.behind ?? 0,
		branchUrl: git?.url ?? '',
		// Read from cache only; the first poll after opening a pane says nothing
		// and the next one has the answer. Never awaited — see pullFor.
		pull: git?.branch ? pullFor(gitMachine, cwd, git.branch) : null,
		messages,
		subagents,
		queue,
		model,
		status: effectiveStatus,
		statusDiagnostic:
			degraded === 'none'
				? piStatusDiagnostic(
						summary.agent,
						effectiveStatus,
						piScreenWorking(visible),
						piTranscriptSettled(messages)
					)
				: undefined,
		// OMP options are relative-key modals: without the live highlight,
		// transcript labels cannot be answered safely. Other harnesses here
		// accept an absolute text label and may use the transcript fallback.
		picker: effectivePicker,
		// No picker, but a menu is open: say so, and where to drive it.
		menu: effectivePicker || effectiveStatus === 'working' ? null : menuFooter(visible),
		degraded,
		degradedMessage: explain(degraded, summary.agent, reason),
		activity,
		suggestion,
		screenTail,
		statusLines,
		statusAnsi,
		hasMore
	} satisfies AgentDetail;

	// This route can carry megabytes of transcript and is polled while open.
	// Most polls are byte-identical. Validate them without sending or parsing
	// the same JSON again; the server still computes current truth first.
	if (summary.readScope !== undefined && summary.readScope !== readScopeFor(params.pane))
		throw error(409, 'the pane target changed while its detail was being read');
	const body = JSON.stringify(payload);
	const etag = `"${createHash('sha256').update(body).digest('base64url').slice(0, 24)}"`;
	const headers = {
		etag,
		'cache-control': 'private, no-cache'
	};
	const notModified = request?.headers.get('if-none-match') === etag;
	if (tracing())
		trace('detail', {
			pane: params.pane,
			agent: summary.agent,
			status: effectiveStatus,
			picker: fingerprint(pickerIdentity(effectivePicker)),
			from: picker ? 'screen' : transcriptPicker ? 'transcript' : '',
			screenMs: Math.round(screenAt - started),
			restMs: Math.round(builtAt - screenAt),
			totalMs: Math.round(performance.now() - started),
			bytes: notModified ? 0 : Buffer.byteLength(body)
		});
	if (notModified) {
		return new Response(null, { status: 304, headers });
	}
	return new Response(body, {
		headers: { ...headers, 'content-type': 'application/json; charset=utf-8' }
	});
};
