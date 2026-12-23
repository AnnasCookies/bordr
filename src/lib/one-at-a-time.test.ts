import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { oneAtATime } from './one-at-a-time';

describe('oneAtATime', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	/** Loads that end only when told to, as one hung on a dropped link does. */
	function setup() {
		const loads: { held: () => boolean; finish: () => void }[] = [];
		const again = vi.fn();
		const refresh = oneAtATime({
			run: (held) => new Promise<void>((finish) => loads.push({ held, finish })),
			again,
			stuckMs: 10_000
		});
		return { loads, again, refresh };
	}

	it('runs one load, and asks once for another when calls came in behind it', async () => {
		const { loads, again, refresh } = setup();
		const first = refresh('a');
		void refresh('a');
		void refresh('a');
		expect(loads).toHaveLength(1);
		expect(again).not.toHaveBeenCalled();
		loads[0].finish();
		await first;
		expect(again).toHaveBeenCalledTimes(1);
		void refresh('a');
		expect(loads).toHaveLength(2);
	});

	it('does not hold one pane back behind a load hanging on another', async () => {
		const { loads, again, refresh } = setup();
		const left = refresh('a');
		void refresh('a');
		void refresh('b');
		expect(loads).toHaveLength(2);
		expect(loads.map((load) => load.held())).toEqual([false, true]);
		// The pane left behind finishes late: nothing of the new one's is undone.
		loads[0].finish();
		await left;
		expect(again).not.toHaveBeenCalled();
		void refresh('b');
		expect(loads).toHaveLength(2);
	});

	/** A hidden tab pauses frames: every overtaken refresh used to load on return. */
	it('leaves only the newest of several overtaken loads holding', () => {
		const { loads, refresh } = setup();
		for (let at = 0; at < 3; at++) {
			void refresh('a');
			vi.advanceTimersByTime(10_000);
		}
		expect(loads.map((load) => load.held())).toEqual([false, false, true]);
	});

	it('unlocks after a load that failed', async () => {
		const run = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
		const refresh = oneAtATime({ run, again: () => {}, stuckMs: 10_000 });
		await expect(refresh('a')).rejects.toThrow('offline');
		await refresh('a');
		expect(run).toHaveBeenCalledTimes(2);
	});
});
