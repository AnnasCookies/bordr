import { pickerIdentity } from '#lib/picker-shortcut.js';
/**
 * What tapping one option of an on-screen picker should leave on the page.
 *
 * A single-select answer is a turn you took: it becomes a "sent" bubble, and
 * once the server confirms the menu moved the card is held off screen until
 * the next read catches up, so it does not come back looking unanswered.
 *
 * A checkbox is not an answer. Ticking one flips a box and the question stays
 * open — the server calls that `accepted` too, because the box provably
 * changed. Treating it like a single-select answer hid the card and its
 * Submit button for the whole hold after the FIRST tick, and put "Red" on
 * screen as though it had been sent, in the middle of choosing. So a
 * multi-select picker is never echoed and never held; Submit is what ends it.
 */

interface OnScreenPicker {
	multi: boolean;
}

/**
 * How long a confirmed answer stays held while no read taken after it has
 * landed. On a slow link the page can go many seconds on old data; showing
 * the answered question again then is the "same question over and over" bug.
 */
export const STALE_HOLD_MS = 30_000;

/** Whether tapping an option is echoed as a message you sent. */
export function echoesAnswer(picker: OnScreenPicker | null | undefined): boolean {
	return picker?.multi !== true;
}

/**
 * Whether a successful answer retires the card for the answered hold.
 *
 * Only on `accepted`: `unknown` is exactly the case where the reader needs
 * to look at the card, and a reply that carries no outcome confirmed nothing.
 */
export function holdsAnswer(
	picker: OnScreenPicker | null | undefined,
	outcome: string | undefined
): boolean {
	return echoesAnswer(picker) && outcome === 'accepted';
}

/**
 * Whether the question card stays off screen.
 *
 * Two reasons, kept apart because they end differently. `sendingKey` is set the
 * instant an option is tapped and cleared when the server replies, so on a slow
 * link the card goes at once instead of sitting untouched for the whole round
 * trip; a refusal or an unconfirmed send then brings it back. `answeredKey` is
 * the hold after the server CONFIRMED the menu moved. Both are matched on the
 * question, so the next question is never swallowed.
 */
export function cardHeld(
	state: {
		paneId: string;
		scope: string;
		pickerKey: string;
		sendingScope: string;
		sendingPaneId: string;
		sendingKey: string;
		answeredPaneId: string;
		answeredScope: string;
		answeredKey: string;
		answeredAt: number;
		/** When the last read the page actually applied was started. */
		freshAt: number;
		now: number;
	},
	holdMs: number
): boolean {
	if (
		state.sendingScope === state.scope &&
		state.sendingPaneId === state.paneId &&
		sameHeldCard(state.sendingKey, state.pickerKey)
	)
		return true;
	return (
		state.answeredScope === state.scope &&
		state.answeredPaneId === state.paneId &&
		sameHeldCard(state.answeredKey, state.pickerKey) &&
		answerHeld(state, holdMs)
	);
}

type HeldPicker = Parameters<typeof pickerIdentity>[0];

/** The free-text row codex adds below a question's own answers once it is open. */
const CODEX_OTHER = /^Other(?: \(write an answer\))?$/i;

/**
 * The answers of a codex question, or null for any other codex dialog.
 *
 * The transcript form holds the question's own choices, so one called "Other"
 * is a choice. Only the opened form has the extra row, always last.
 */
function codexAnswers(picker: NonNullable<HeldPicker>): string[] | null {
	const labels = picker.options.map((o) => o.label);
	if (picker.answer === 'text') return labels;
	const last = picker.options.at(-1);
	return last && (last.writeIn || CODEX_OTHER.test(last.label)) ? labels.slice(0, -1) : null;
}

/**
 * The key a held card is matched by; compare two with `sameHeldCard`.
 *
 * Only a codex question is shown from two sources, the transcript and then
 * the screen once the answer opens it, so only that gets the loose key.
 * Everywhere else the full identity stands, codex's approvals included: two
 * permission prompts can differ only in `context` (the command), and the
 * second must not be hidden as the first.
 */
export function heldKey(picker: HeldPicker, agent: string): string {
	const answers = picker && agent === 'codex' ? codexAnswers(picker) : null;
	if (!picker || !answers) return pickerIdentity(picker);
	// An object, where `pickerIdentity` writes an array: the two never collide.
	return JSON.stringify({ asked: (picker.question ?? '').replace(/\s+/g, ''), answers });
}

function looseKey(key: string): { asked: string; answers: string[] } | null {
	return key.startsWith('{') ? JSON.parse(key) : null;
}

/**
 * Whether two held keys are one card.
 *
 * The screen parser keeps a single row of a question that wraps, so a loose
 * key also matches when one wording contains the other and the answers are
 * the same. Full identities match only when identical.
 */
export function sameHeldCard(a: string, b: string): boolean {
	if (a === b) return a !== '';
	const [one, other] = [looseKey(a), looseKey(b)];
	if (!one?.asked || !other?.asked) return false;
	return (
		JSON.stringify(one.answers) === JSON.stringify(other.answers) &&
		(one.asked.includes(other.asked) || other.asked.includes(one.asked))
	);
}

/**
 * The hold after a confirmed answer: `holdMs` once a read taken after the
 * answer has landed, and up to `STALE_HOLD_MS` while none has. A clock alone
 * ran out on a slow link with the old question still on the page.
 */
export function answerHeld(
	state: { answeredAt: number; freshAt: number; now: number },
	holdMs: number
): boolean {
	const age = state.now - state.answeredAt;
	return age < holdMs || (state.freshAt < state.answeredAt && age < STALE_HOLD_MS);
}
