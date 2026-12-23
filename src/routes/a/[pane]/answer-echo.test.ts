import { describe, expect, it } from 'vitest';
import { parsePicker } from '#lib/server/picker.js';
import {
	answerHeld,
	cardHeld,
	echoesAnswer,
	heldKey,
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
});

describe('heldKey', () => {
	const options = (labels: string[]) =>
		labels.map((label, at) => ({ index: at + 1, label, selected: at === 0 }));
	const approval = (command: string) => ({
		question: 'Would you like to run the following command?',
		context: [command],
		options: options(['Yes', 'No'])
	});
	/** A codex question as the transcript gives it, before the answer opens it. */
	const asked = (question: string, labels: string[]) => ({
		question,
		context: [],
		answer: 'text' as const,
		options: options(labels)
	});
	/** The same kind of question as the screen gives it, once open. */
	const opened = (question: string, labels: string[], extra = 'Other (write an answer)') => ({
		question,
		context: ['whatever codex drew above it'],
		options: options([...labels, extra])
	});
	const held = {
		paneId: 'a',
		scope: '',
		sendingScope: '',
		sendingPaneId: 'a',
		sendingKey: '',
		answeredScope: '',
		answeredPaneId: 'a',
		answeredKey: '',
		answeredAt: 1000,
		freshAt: 2000,
		now: 3000
	};
	type Card = Parameters<typeof heldKey>[0];
	/** Whether answering one card hides the other, while it sends and once it is accepted. */
	const same = (answered: Card, next: Card, agent = 'codex') => {
		const [key, pickerKey] = [heldKey(answered, agent), heldKey(next, agent)];
		const sending = cardHeld({ ...held, pickerKey, sendingKey: key }, 8000);
		expect(cardHeld({ ...held, pickerKey, answeredKey: key }, 8000)).toBe(sending);
		return sending;
	};

	it.each(['claude', 'codex'])('tells two %s approvals apart by their command', (agent) => {
		expect(same(approval('rm a'), approval('rm b'), agent)).toBe(false);
		expect(same(approval('rm a'), approval('rm a'), agent)).toBe(true);
	});

	it('knows a codex question from the transcript and from the screen as one', () => {
		const transcript = asked('Which fruit do you like?', ['Apple', 'Banana']);
		for (const extra of ['Other', 'Other (write an answer)'])
			expect(
				same(transcript, opened('Which  fruit do you like?', ['Apple', 'Banana'], extra))
			).toBe(true);
		const writeIn = opened('Which fruit do you like?', ['Apple', 'Banana'], 'Type something.');
		writeIn.options[2] = Object.assign(writeIn.options[2], { writeIn: true });
		expect(same(transcript, writeIn)).toBe(true);
	});

	it('does not take a different question, or no question, for the one answered', () => {
		const fruit = asked('Which fruit do you like?', ['Apple', 'Banana']);
		expect(same(fruit, opened('Which one is ripe?', ['Apple', 'Banana']))).toBe(false);
		expect(same(fruit, opened('Which fruit do you like?', ['Apple', 'Cherry']))).toBe(false);
		expect(same(fruit, opened('', ['Apple', 'Banana']))).toBe(false);
		expect(heldKey(null, 'codex')).toBe('');
	});

	/** Both are whole questions: one ending in the other's words does not make them one. */
	it('shows a question that only contains the wording of the one answered', () => {
		const [first, next] = ['Proceed?', 'Production is next. Proceed?'];
		for (const form of [asked, opened]) {
			expect(same(form(first, ['Yes', 'No']), form(next, ['Yes', 'No']))).toBe(false);
			expect(same(asked(first, ['Yes', 'No']), form(next, ['Yes', 'No']))).toBe(false);
			expect(same(asked(next, ['Yes', 'No']), form(first, ['Yes', 'No']))).toBe(false);
		}
	});

	it("keeps a question's own Other choice", () => {
		const [two, three] = [
			asked('Which?', ['One', 'Two']),
			asked('Which?', ['One', 'Two', 'Other'])
		];
		expect(same(two, three)).toBe(false);
		// Only the row codex added goes, not the choice above it.
		expect(same(three, opened('Which?', ['One', 'Two', 'Other']))).toBe(true);
	});

	/** The answered card came back: the parser keeps one row of a question that wraps. */
	it('holds a wrapped question through its opened form, while sending and once answered', () => {
		const rows = [
			'Where will you test Sera? The staging site needs a deploy first, and the local preview',
			'runs from the main worktree, so pick the one whose build you will actually look at.'
		];
		const labels = ['Existing staging site', 'Local preview'];
		const parsed = parsePicker(
			[
				...rows.map((row) => `  ${row}`),
				'',
				`  › 1. ${labels[0]}`,
				`    2. ${labels[1]}`,
				'    3. Other (write an answer)',
				'',
				'  enter submit   ctrl + ] skip'
			].join('\n')
		);
		// The premise: one row of the two is all the parsed question has.
		expect(rows).toContain(parsed?.question);

		// What the detail route adds once it has checked the whole question is on screen.
		const openedFrom = { question: rows.join(' '), answers: labels };
		const question = asked(rows.join(' '), labels);
		for (const form of [parsed!, opened(rows[1], labels)])
			expect(same(question, { ...form, openedFrom })).toBe(true);
		expect(same(question, opened('Which build do you want?', labels))).toBe(false);
	});
});
