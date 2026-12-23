/**
 * Runs one load at a time for the thing on screen, and once more after it if
 * another was asked for meanwhile.
 *
 * `key` is what is being loaded (the pane): a load still hanging for a pane
 * you have left never holds back the one you are on. Keyed here rather than
 * released when the pane changes, because the event that first refreshes the
 * new pane can run before the page's own pane-change effect, and a release
 * after it would drop that refresh.
 */
export function oneAtATime(options: {
	/** `held` turns false once a later load has taken over from this one. */
	run: (held: () => boolean) => Promise<void>;
	/** Called when a load ends that others were waiting behind. */
	again: () => void;
	/** A load running this long is stuck, and the next call overtakes it. */
	stuckMs: number;
}) {
	let holder: { key: string; since: number; again: boolean } | null = null;
	return async (key: string): Promise<void> => {
		if (holder?.key === key && Date.now() - holder.since < options.stuckMs) {
			holder.again = true;
			return;
		}
		const mine = (holder = { key, since: Date.now(), again: false });
		try {
			await options.run(() => holder === mine);
		} finally {
			// An overtaken load finishing late must not unlock the one after it.
			if (holder === mine) {
				holder = null;
				if (mine.again) options.again();
			}
		}
	};
}
