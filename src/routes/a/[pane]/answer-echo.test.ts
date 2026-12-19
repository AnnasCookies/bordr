import { describe, expect, it } from 'vitest';
import {
	answerHeld,
	cardHeld,
	echoesAnswer,
	heldKey,
	holdKey,
	holdsAnswer,
	STALE_HOLD_MS
} from './answer-echo';

const SINGLE = { multi: false };
const MULTI = { multi: true };

describe('answering a picker', () => {
	it('echoes and holds a confirmed single-select answer', () => {
		expect(echoesAnswer(SINGLE)).toBe(true);
		expect(holdsAnswer(SINGLE, 'accepted')).toBe(true);
	});

	/** Unconfirmed is when the reader must see the card: echo, but never hide it. */
	it('keeps the card for an unconfirmed single-select answer', () => {
		expect(echoesAnswer(SINGLE)).toBe(true);
		expect(holdsAnswer(SINGLE, 'unknown')).toBe(false);
		expect(holdsAnswer(SINGLE, undefined)).toBe(false);
	});

	/**
	 * The bug this exists for: the answer route says `accepted` when a box
	 * flips, and that hid the card and its Submit button after the first tick
	 * and showed the ticked option as a sent message.
	 */
	it('never hides or echoes a multi-select picker after a tick', () => {
		expect(echoesAnswer(MULTI)).toBe(false);
		expect(holdsAnswer(MULTI, 'accepted')).toBe(false);
		expect(holdsAnswer(MULTI, 'unknown')).toBe(false);
	});

	/** A picker gone by the time of the tap behaves as it always did. */
	it('treats a missing picker as single-select', () => {
		expect(echoesAnswer(null)).toBe(true);
		expect(holdsAnswer(undefined, 'accepted')).toBe(true);
	});
});

describe('holding the question card', () => {
	const base = {
		paneId: 'a',
		scope: 'original',
		sendingScope: 'original',
		answeredScope: 'original',
		sendingPaneId: 'a',
		answeredPaneId: 'a',
		pickerKey: 'q1',
		sendingKey: '',
		answeredKey: '',
		answeredAt: 0,
		freshAt: 0,
		now: 1000
	};

	it('hides the card the moment an option is tapped, before the server replies', () => {
		expect(cardHeld({ ...base, sendingKey: 'q1' }, 8000)).toBe(true);
	});

	it('shows it again once the reply clears the sending mark without confirming', () => {
		expect(cardHeld({ ...base, sendingKey: '' }, 8000)).toBe(false);
	});

	it('holds after a confirmed answer, for the hold and no longer', () => {
		// A read started after the answer has landed: the plain hold applies.
		const held = { ...base, answeredKey: 'q1', answeredAt: 1000, freshAt: 2000 };
		expect(cardHeld({ ...held, now: 5000 }, 8000)).toBe(true);
		expect(cardHeld({ ...held, now: 9001 }, 8000)).toBe(false);
	});

	it('never hides another pane with an identical question while a reply is in flight', () => {
		expect(cardHeld({ ...base, paneId: 'b', sendingKey: 'q1' }, 8000)).toBe(false);
		expect(cardHeld({ ...base, paneId: 'b', answeredKey: 'q1', answeredAt: 1000 }, 8000)).toBe(
			false
		);
	});

	it('does not hold an identical question after the same pane address is retargeted', () => {
		expect(cardHeld({ ...base, scope: 'replacement', sendingKey: 'q1' }, 8000)).toBe(false);
		expect(
			cardHeld({ ...base, scope: 'replacement', answeredKey: 'q1', answeredAt: 1000 }, 8000)
		).toBe(false);
	});

	it('never swallows a different question', () => {
		expect(cardHeld({ ...base, sendingKey: 'q1', pickerKey: 'q2' }, 8000)).toBe(false);
		expect(cardHeld({ ...base, answeredKey: 'q1', pickerKey: 'q2' }, 8000)).toBe(false);
	});
});

describe('the hold after a confirmed answer', () => {
	/** The slow-link bug: the clock ran out while the page still had only old reads. */
	it('outlasts the clock until a read taken after the answer lands', () => {
		const stale = { answeredAt: 1000, freshAt: 900 };
		expect(answerHeld({ ...stale, now: 1000 + 9_000 }, 8_000)).toBe(true);
		expect(answerHeld({ ...stale, now: 1000 + STALE_HOLD_MS }, 8_000)).toBe(false);
		expect(answerHeld({ answeredAt: 1000, freshAt: 1500, now: 1000 + 9_000 }, 8_000)).toBe(false);
		expect(answerHeld({ answeredAt: 1000, freshAt: 1500, now: 1000 + 7_000 }, 8_000)).toBe(true);
	});

	/** Codex: the transcript question and the opened dialog are one question. */
	it('keys a Codex question the same from the transcript and from the screen', () => {
		const transcript = {
			question: 'Which fruit do you like?',
			options: [{ label: 'Apple' }, { label: 'Banana' }]
		};
		const opened = {
			question: 'Which  fruit do you like?',
			options: [{ label: 'Apple' }, { label: 'Banana' }, { label: 'Other' }]
		};
		expect(holdKey(opened)).toBe(holdKey(transcript));
		expect(holdKey({ ...transcript, question: 'Which drink?' })).not.toBe(holdKey(transcript));
		expect(holdKey(null)).toBe('');
	});
});

describe('heldKey', () => {
	const ask = (context: string[]) => ({
		question: 'Do you want to proceed?',
		context,
		options: [
			{ index: 1, label: 'Yes', selected: false },
			{ index: 2, label: 'No', selected: false }
		]
	});
	it('tells two permission prompts apart by their command', () => {
		expect(heldKey(ask(['rm a']), 'claude')).not.toBe(heldKey(ask(['rm b']), 'claude'));
	});
	it('keeps the loose key for Codex, whose question comes from two sources', () => {
		expect(heldKey(ask(['a']), 'codex')).toBe(heldKey(ask(['b']), 'codex'));
	});
});
