import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	drainTicks,
	shownChecked,
	tickHolds,
	tickKey,
	withoutTick,
	withTick
} from './optimistic-ticks';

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

describe('the queue of taps made while a tick is going out', () => {
	const a1 = { paneId: 'a', dialog: 'q1', index: 1 };
	const a2 = { paneId: 'a', dialog: 'q1', index: 2 };
	const old = { paneId: 'a', dialog: 'q0', index: 3 };
	const b1 = { paneId: 'b', dialog: 'q1', index: 1 };

	it('sends the next tap in order, on the pane and question it was made on', () => {
		expect(drainTicks([a1, b1, a2], 'a', 'q1')).toEqual({
			next: a1,
			queue: [b1, a2],
			dropped: []
		});
	});

	it('drops a tap made on a question that is no longer on screen', () => {
		expect(drainTicks([old, a1], 'a', 'q1')).toEqual({ next: a1, queue: [], dropped: [old] });
	});

	it("drops the pane's taps when the send fails or the page has left the pane, never sending them elsewhere", () => {
		const left = drainTicks([a1, a2, b1], 'a', null);
		expect(left).toEqual({ next: undefined, queue: [b1], dropped: [a1, a2] });
		// The pane now on screen finds nothing of the old pane's to send.
		expect(drainTicks(left.queue, 'c', 'q1').next).toBeUndefined();
	});
});

describe('the lapse timer for a tapped box', () => {
	afterEach(() => vi.useRealTimers());

	it('runs one timer per box, restarted by a new tap or by the send settling', () => {
		vi.useFakeTimers();
		const lapsed: string[] = [];
		const holds = tickHolds((key) => lapsed.push(key), 6000);
		holds.hold('box');
		vi.advanceTimersByTime(5000);
		holds.hold('box'); // the send settled, or the box was tapped again
		vi.advanceTimersByTime(5000);
		expect(lapsed).toEqual([]);
		vi.advanceTimersByTime(1000);
		expect(lapsed).toEqual(['box']);
	});

	it('stops a timer on release', () => {
		vi.useFakeTimers();
		const lapsed: string[] = [];
		const holds = tickHolds((key) => lapsed.push(key), 6000);
		holds.hold('box');
		holds.release('box');
		vi.advanceTimersByTime(10_000);
		expect(lapsed).toEqual([]);
	});
});
