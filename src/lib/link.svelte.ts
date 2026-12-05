import { median, type Link } from '#lib/link.js';

/**
 * The round trip to bordr and how Tailscale carries it, for the header pill
 * and the Connection page alike: one ping loop however many show it.
 *
 * Three pings one after another every five seconds, the middle one kept, so
 * a single slow packet is not the number. The path (direct or relayed) is
 * asked for less often; it changes on a network switch, not every second.
 * Nothing is sent while the page is hidden.
 */
const PING_MS = 5000;
const LINK_MS = 30_000;
const KEEP = 20;
const GRACE_MS = 2000;

let link = $state<Link | null>(null);
let rtts = $state<number[]>([]);
let holders = 0;
let timers: ReturnType<typeof setInterval>[] = [];
let closing: ReturnType<typeof setTimeout> | undefined;
let measuring = false;
/** Rounds in a row that failed: after two the number on screen is greyed as old. */
let misses = $state(0);

async function ping(): Promise<number> {
	const started = performance.now();
	const res = await fetch('/api/link/ping', {
		cache: 'no-store',
		// A request stuck on a phone in a tunnel must not hold up the next sample.
		signal: AbortSignal.timeout(5000)
	});
	// A fast refusal (502 from tailscale serve, 421 from the bind guard) is not a round trip.
	if (!res.ok) throw new Error(`ping answered ${res.status}`);
	return performance.now() - started;
}

async function measure() {
	if (document.hidden || measuring) return;
	measuring = true;
	try {
		const samples = [await ping(), await ping(), await ping()];
		rtts = [...rtts.slice(-(KEEP - 1)), Math.round(median(samples))];
		misses = 0;
	} catch {
		// Offline or refused: the last number stays, greyed once it is old.
		misses += 1;
	} finally {
		measuring = false;
	}
}

async function loadLink() {
	if (document.hidden) return;
	try {
		const res = await fetch('/api/link', { cache: 'no-store' });
		if (res.ok) link = (await res.json()) as Link;
	} catch {
		// Keep the last answer.
	}
}

/** Back from the background: the number on screen is old, so take a fresh one. */
function onVisible() {
	if (document.hidden) return;
	void measure();
	void loadLink();
}

export const linkStore = {
	get link() {
		return link;
	},
	get rtts() {
		return rtts;
	},
	get latest(): number | undefined {
		return rtts.at(-1);
	},
	/** The last number is old: two rounds in a row have failed since. */
	get stale(): boolean {
		return misses >= 2;
	},
	start() {
		holders += 1;
		clearTimeout(closing);
		closing = undefined;
		if (timers.length) return;
		onVisible();
		timers = [
			setInterval(() => void measure(), PING_MS),
			setInterval(() => void loadLink(), LINK_MS)
		];
		document.addEventListener('visibilitychange', onVisible);
	},
	stop() {
		holders = Math.max(0, holders - 1);
		if (holders > 0) return;
		clearTimeout(closing);
		closing = setTimeout(() => {
			if (holders > 0) return;
			timers.forEach(clearInterval);
			timers = [];
			document.removeEventListener('visibilitychange', onVisible);
		}, GRACE_MS);
	},
	/** Ask for the path now, for a page that wants it fresh. */
	refresh: loadLink
};

/** Green for a direct path, amber when relayed, grey when not known yet. */
export function linkTone(value: Link | null): 'good' | 'slow' | 'unknown' {
	if (!value) return 'unknown';
	if (value.path === 'direct' || value.path === 'local') return 'good';
	if (value.path === 'relay' || value.path === 'peer-relay') return 'slow';
	return 'unknown';
}
