import { describe, expect, it } from 'vitest';
import { shownChecked, tickKey, withoutTick, withTick } from './optimistic-ticks';

describe('optimistic ticks', () => {
	const key = tickKey('p1', 'dialog', 2);

	it('shows what the screen says until a tap says otherwise', () => {
		expect(shownChecked({}, key, true)).toBe(true);
		expect(shownChecked({}, key, false)).toBe(false);
	});

	it('shows the tap at once, in either direction, whatever the screen still says', () => {
		expect(shownChecked(withTick({}, key, true), key, false)).toBe(true);
		expect(shownChecked(withTick({}, key, false), key, true)).toBe(false);
	});

	it('takes a tick back when the send fails', () => {
		const pending = withTick({}, key, true);
		expect(shownChecked(withoutTick(pending, key), key, false)).toBe(false);
	});

	it('keeps boxes apart by pane, question and option', () => {
		const pending = withTick({}, key, true);
		expect(shownChecked(pending, tickKey('p1', 'dialog', 3), false)).toBe(false);
		expect(shownChecked(pending, tickKey('p2', 'dialog', 2), false)).toBe(false);
		expect(shownChecked(pending, tickKey('p1', 'other', 2), false)).toBe(false);
	});

	it('does not copy the map to remove a box that is not there', () => {
		const pending = {};
		expect(withoutTick(pending, key)).toBe(pending);
	});
});
