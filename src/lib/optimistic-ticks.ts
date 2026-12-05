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
