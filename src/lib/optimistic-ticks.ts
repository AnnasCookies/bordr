/**
 * A checkbox you have just tapped, shown at once while the server catches up.
 *
 * A tick is a keystroke into a terminal, confirmed by reading the screen back,
 * so on a bad connection the box used to sit unchanged for seconds and invite a
 * second tap, which un-ticks it. The tap now flips the box on the spot; the
 * answer from the server either agrees (nothing to do), or fails (the tick is
 * taken back), and a tick the server never confirms lapses after a few seconds
 * so a stale guess cannot stay on screen.
 */
export const TICK_HOLD_MS = 6000;

export type PendingTicks = Record<string, boolean>;

/** One box: which pane, which question, which option. */
export const tickKey = (paneId: string, dialog: string, index: number) =>
	`${paneId}\u0000${dialog}\u0000${index}`;

/** What to draw: the tap you just made if there is one, else what the screen says. */
export function shownChecked(pending: PendingTicks, key: string, actual: boolean): boolean {
	return key in pending ? pending[key] : actual;
}

/** The map with this box set to what the tap asked for. */
export function withTick(pending: PendingTicks, key: string, want: boolean): PendingTicks {
	return { ...pending, [key]: want };
}

/** The map without this box. */
export function withoutTick(pending: PendingTicks, key: string): PendingTicks {
	if (!(key in pending)) return pending;
	const rest = { ...pending };
	delete rest[key];
	return rest;
}

/** A tap made while an earlier tick on the same pane was still going out. */
export type QueuedTick = { paneId: string; dialog: string; index: number };

/**
 * After a send on `paneId` settles: the next tap to send there, and the taps
 * to drop. A tap goes only to the pane and question it was made on, so a tap
 * queued before a swipe or before the question changed is dropped, never sent
 * to whatever is on screen now. `dialog` is the question on screen now, or
 * null to drop everything queued on that pane (the send failed, or the page
 * has moved to another pane). Other panes' taps are left alone.
 */
export function drainTicks(
	queue: QueuedTick[],
	paneId: string,
	dialog: string | null
): { next: QueuedTick | undefined; queue: QueuedTick[]; dropped: QueuedTick[] } {
	const mine = queue.filter((q) => q.paneId === paneId);
	const others = queue.filter((q) => q.paneId !== paneId);
	const live = dialog === null ? [] : mine.filter((q) => q.dialog === dialog);
	const [next, ...waiting] = live;
	return {
		next,
		queue: [...others, ...waiting],
		dropped: mine.filter((q) => !live.includes(q))
	};
}

/**
 * One lapse timer per box. A new tap on the box replaces its timer, so an
 * older timer cannot delete the newer tap's guess, and `hold` again when the
 * send settles restarts it, so a slow send is not undone while still in flight.
 */
export function tickHolds(lapse: (key: string) => void, ms = TICK_HOLD_MS) {
	const timers = new Map<string, ReturnType<typeof setTimeout>>();
	return {
		hold(key: string) {
			clearTimeout(timers.get(key));
			timers.set(
				key,
				setTimeout(() => {
					timers.delete(key);
					lapse(key);
				}, ms)
			);
		},
		release(key: string) {
			clearTimeout(timers.get(key));
			timers.delete(key);
		}
	};
}
