import type { MachineStatus, WorkspaceNode } from '#lib/types.js';

/**
 * The session tree from `/api/panes`, fetched once for everyone who shows it.
 *
 * The sidebar, the tab bar and the split layout each polled it every five
 * seconds on their own, and the drawer can mount a second sidebar: up to a
 * dozen 27 KB fetches every 30 seconds for one tree that rarely changes. One
 * poll now feeds them all, and it sends the last ETag so an unchanged tree
 * comes back as an empty 304.
 *
 * Reference counted with a grace period, like the agents store: during a
 * navigation the incoming page can mount before the outgoing one goes.
 */
export type PanesBody = {
	workspaces: WorkspaceNode[];
	machines: MachineStatus[];
	offered: string[];
};

const POLL_MS = 5000;
const GRACE_MS = 2000;

let body = $state<PanesBody | null>(null);
let etag = '';
let holders = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let closing: ReturnType<typeof setTimeout> | undefined;
let inFlight: Promise<void> | null = null;

function normalise(value: unknown): PanesBody | null {
	if (typeof value !== 'object' || value === null) return null;
	const v = value as Partial<Record<keyof PanesBody, unknown>>;
	return {
		workspaces: Array.isArray(v.workspaces) ? (v.workspaces as WorkspaceNode[]) : [],
		machines: Array.isArray(v.machines) ? (v.machines as MachineStatus[]) : [],
		offered: Array.isArray(v.offered) ? (v.offered as string[]) : []
	};
}

async function fetchOnce(): Promise<void> {
	try {
		const res = await fetch('/api/panes', {
			headers: etag ? { 'if-none-match': etag } : {},
			// The browser's own cache must not answer for us: the ETag is ours.
			cache: 'no-store'
		});
		if (res.status === 304 || !res.ok) return;
		const next = normalise(await res.json());
		if (!next) return;
		etag = res.headers.get('etag') ?? '';
		body = next;
	} catch {
		// A failed poll keeps the last tree rather than blanking it.
	}
}

/** One request at a time: a slow poll must not stack a second behind it. */
function load(): Promise<void> {
	inFlight ??= fetchOnce().finally(() => (inFlight = null));
	return inFlight;
}

export const panesStore = {
	get value(): PanesBody | null {
		return body;
	},
	/**
	 * Ask again now, for something that just changed the tree (a pane closed).
	 * A poll already in flight may have started before the change, so wait it
	 * out and ask fresh rather than joining it.
	 */
	async refresh() {
		await inFlight;
		return load();
	},
	start() {
		holders += 1;
		clearTimeout(closing);
		closing = undefined;
		if (timer) return;
		void load();
		timer = setInterval(() => void load(), POLL_MS);
	},
	stop() {
		holders = Math.max(0, holders - 1);
		if (holders > 0) return;
		clearTimeout(closing);
		closing = setTimeout(() => {
			if (holders > 0) return;
			clearInterval(timer);
			timer = undefined;
		}, GRACE_MS);
	}
};
