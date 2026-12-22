import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

// Each test re-imports the store for fresh module state, and on a busy machine
// that import alone has taken seconds: the default 5 s timed tests out.
vi.setConfig({ testTimeout: 30_000 });

type Reply = { status: number; etag?: string; body?: unknown };

let replies: Reply[];
let fetches: { url: string; ifNoneMatch: string | undefined; settle: () => void }[];

/** A fetch whose replies the test releases one at a time, to hold a poll in flight. */
function stubFetch() {
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string, init: RequestInit) => {
			const reply = replies.shift() ?? { status: 304 };
			return new Promise<Response>((resolve) => {
				fetches.push({
					url,
					ifNoneMatch: (init.headers as Record<string, string>)['if-none-match'],
					settle: () =>
						resolve(
							new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
								status: reply.status,
								headers: reply.etag ? { etag: reply.etag } : {}
							})
						)
				});
			});
		})
	);
}

const tree = (name: string) => ({ workspaces: [{ name }], machines: [], offered: [] });

async function load() {
	vi.resetModules();
	return (await import('./panes.svelte')).panesStore;
}

/** Let resolved fetches run through to the store. */
const flush = () => vi.advanceTimersByTimeAsync(0);

// Compile the module once here, so the per-test imports only re-run it.
beforeAll(async () => {
	await import('./panes.svelte');
}, 60_000);

beforeEach(() => {
	vi.useFakeTimers();
	replies = [];
	fetches = [];
	stubFetch();
});

afterEach(() => {
	// A store a test left holding must not poll into the next test's fetches.
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it('shares one poll between holders, and sends the last ETag so a 304 keeps the tree', async () => {
	const store = await load();
	replies.push({ status: 200, etag: '"a"', body: tree('one') }, { status: 304 });
	store.start();
	store.start();
	expect(fetches).toHaveLength(1);
	fetches[0].settle();
	await flush();
	expect(store.value?.workspaces).toEqual([{ name: 'one' }]);

	await vi.advanceTimersByTimeAsync(5000);
	expect(fetches).toHaveLength(2);
	expect(fetches[1].ifNoneMatch).toBe('"a"');
	fetches[1].settle();
	await flush();
	expect(store.value?.workspaces).toEqual([{ name: 'one' }]);
	store.stop();
	store.stop();
});

it('keeps polling through a handover, and stops once the grace period passes with no holder', async () => {
	const store = await load();
	store.start();
	fetches[0].settle();
	store.stop();
	store.start(); // the next page mounts inside the grace period
	await vi.advanceTimersByTimeAsync(5000);
	expect(fetches).toHaveLength(2);
	fetches[1].settle();

	store.stop();
	await vi.advanceTimersByTimeAsync(2000 + 10_000);
	expect(fetches).toHaveLength(2);
});

it('refresh waits out a poll already in flight and asks again, so a change made since is seen', async () => {
	const store = await load();
	replies.push({ status: 200, body: tree('before') }, { status: 200, body: tree('after') });
	store.start();
	const refreshed = store.refresh(); // a tab was just made while the first poll is out
	fetches[0].settle();
	await flush();
	expect(fetches).toHaveLength(2);
	fetches[1].settle();
	await refreshed;
	expect(store.value?.workspaces).toEqual([{ name: 'after' }]);
	store.stop();
});
