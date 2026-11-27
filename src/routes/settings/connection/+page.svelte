<script lang="ts">
	import { onMount } from 'svelte';
	import { version } from '$app/env';
	import SettingsNav from '#lib/components/settings-nav.svelte';
	import AppHeader from '#lib/components/app-header.svelte';
	import SessionTree from '#lib/components/session-tree.svelte';
	import { screen, watchWide } from '#lib/wide.svelte.js';
	import { agentStore } from '#lib/agents.svelte.js';
	import ConnectionBanner, { type Connection } from '#lib/components/connection-banner.svelte';
	import TabBar from '#lib/components/tab-bar.svelte';
	import { linkLabel, median, type Link } from '#lib/link.js';

	const store = agentStore;
	/** Ticks so the "last event" age counts up rather than freezing on load. */
	let now = $state(Date.now());

	/** How this device reaches the bordr machine, and how long a round trip takes. */
	let link = $state<Link | null>(null);
	let rtts = $state<number[]>([]);
	const latest = $derived(rtts.at(-1));
	const best = $derived(rtts.length ? Math.min(...rtts) : undefined);
	const worst = $derived(rtts.length ? Math.max(...rtts) : undefined);

	async function ping(): Promise<number> {
		const started = performance.now();
		await fetch('/api/link/ping', { cache: 'no-store' });
		return performance.now() - started;
	}

	/** Three pings one after another, the middle one kept: a single slow packet is noise. */
	async function measure() {
		if (document.hidden) return;
		try {
			const samples = [await ping(), await ping(), await ping()];
			rtts = [...rtts.slice(-19), Math.round(median(samples))];
		} catch {
			// Offline for a moment: the connection card above already says so.
		}
	}

	async function loadLink() {
		if (document.hidden) return;
		try {
			const res = await fetch('/api/link', { cache: 'no-store' });
			if (res.ok) link = await res.json();
		} catch {
			// Keep the last answer.
		}
	}

	onMount(() => {
		store.start();
		const timer = setInterval(() => (now = Date.now()), 1000);
		void measure();
		void loadLink();
		const pinger = setInterval(() => void measure(), 5000);
		const looker = setInterval(() => void loadLink(), 10_000);
		return () => {
			clearInterval(timer);
			clearInterval(pinger);
			clearInterval(looker);
			store.stop();
		};
	});

	const LINK_DOT: Record<Link['path'], string> = {
		direct: 'bg-ahead',
		'peer-relay': 'bg-status-working',
		relay: 'bg-status-working',
		local: 'bg-ahead',
		unknown: 'bg-faint'
	};

	const DOT: Record<Connection, string> = {
		live: 'bg-done',
		reconnecting: 'bg-faint',
		silent: 'bg-blocked',
		stale: 'bg-blocked',
		bordr: 'bg-blocked',
		herdr: 'bg-blocked',
		incompatible: 'bg-danger'
	};

	const age = $derived(
		store.lastSeen ? `${Math.max(0, Math.round((now - store.lastSeen) / 1000))}s ago` : 'never'
	);
	const host = $derived(typeof location === 'undefined' ? '' : location.host);

	const TILES = $derived([
		{ label: 'herdr session', value: store.compat?.session ?? '—' },
		{
			label: 'protocol · compat',
			value: `${store.compat?.protocol ?? '—'} · ${store.compat?.level ?? '—'}`
		},
		{ label: 'bordr build', value: buildStamp(version) }
	]);

	/** SvelteKit's default version is the build's epoch millis; a clock time is what a person can compare against a deploy. */
	function buildStamp(raw: string): string {
		const millis = Number(raw);
		if (!Number.isFinite(millis) || millis < 1e12) return raw;
		return new Date(millis).toLocaleString(undefined, {
			day: '2-digit',
			month: 'short',
			hour: '2-digit',
			minute: '2-digit'
		});
	}

	/** Every banner state, so the copy can be checked without provoking a fault. */
	const SAMPLES: Connection[] = ['bordr', 'silent', 'herdr', 'stale', 'incompatible'];

	$effect(() => watchWide());

	let treeOpen = $state(false);
</script>

<div class="flex min-h-dvh flex-col lg:h-dvh lg:min-h-0 lg:overflow-hidden">
	<!--
		The same app bar as everywhere else.

		This page drew its OWN back arrow in the title row, from before the bar
		had one. Now the bar does, and the two sat side by side pointing at
		different places — the agents list and Settings — with the one that
		looks like the back button being the wrong one. One arrow, aimed here at
		the page this sits under.
	-->
	{#snippet title()}
		<h1 class="truncate text-[17px] font-semibold">Connection</h1>
	{/snippet}

	<header class="shrink-0 border-b border-hairline">
		<AppHeader
			onmenu={() => (treeOpen = true)}
			menuLabel="Workspaces"
			menuExpanded={treeOpen}
			middle={title}
			backTo="/settings"
			backLabel="Back to settings"
		/>
	</header>

	<div class="flex w-full min-w-0 flex-1 lg:min-h-0">
		{#if screen.wide}
			<SettingsNav active="connection" />
		{/if}
		<div class="flex min-w-0 flex-1 flex-col lg:min-h-0 lg:overflow-y-auto">
			<main
				class="mx-auto w-full max-w-3xl flex-1 space-y-5 px-4 pt-3 pb-24 lg:mx-0 lg:px-6 lg:pb-8"
			>
				<section
					class="overflow-hidden rounded-xl border border-hairline bg-card"
					aria-label="Link to the bordr machine"
				>
					<div class="flex items-center gap-2.5 border-b border-hairline px-3.5 py-3">
						<span
							class="h-2.5 w-2.5 shrink-0 rounded-full {link ? LINK_DOT[link.path] : 'bg-faint'}"
						></span>
						<span class="min-w-0 flex-1 truncate text-[17px] font-semibold" data-link-path
							>{linkLabel(link)}</span
						>
						<span class="shrink-0 font-mono text-[17px]" data-link-ms
							>{latest === undefined ? '…' : `${latest} ms`}</span
						>
					</div>
					<dl class="divide-y divide-black/[.06] text-[13px] dark:divide-white/[.06]">
						{#if link?.peer}
							<div class="flex gap-3 px-3.5 py-2.5">
								<dt class="w-28 shrink-0 text-muted">this device</dt>
								<dd class="min-w-0 flex-1 truncate font-mono">
									{link.peer}{link.os ? ` · ${link.os}` : ''}
								</dd>
							</div>
						{/if}
						{#if link?.endpoint}
							<div class="flex gap-3 px-3.5 py-2.5">
								<dt class="w-28 shrink-0 text-muted">via</dt>
								<dd class="min-w-0 flex-1 truncate font-mono">{link.endpoint}</dd>
							</div>
						{/if}
						<div class="flex gap-3 px-3.5 py-2.5">
							<dt class="w-28 shrink-0 text-muted">round trip</dt>
							<dd class="min-w-0 flex-1 font-mono">
								{#if best !== undefined && worst !== undefined}
									best {best} ms · worst {worst} ms · last {rtts.length}
								{:else}
									measuring…
								{/if}
							</dd>
						</div>
					</dl>
					{#if link?.path === 'relay'}
						<p class="border-t border-hairline px-3.5 py-2.5 text-[12px] text-muted">
							Tailscale could not make a direct path, so every request goes through its relay server{link.relay
								? ` in ${link.relay}`
								: ''}. Expect slower answers. It often goes direct on Wi-Fi, or after a minute of
							use while Tailscale works a path out.
						</p>
					{:else if link?.reason}
						<p class="border-t border-hairline px-3.5 py-2.5 text-[12px] text-muted">
							{link.reason}
						</p>
					{/if}
				</section>

				<section class="overflow-hidden rounded-xl border border-hairline bg-card">
					<div class="flex items-center gap-2.5 border-b border-hairline px-3.5 py-3">
						<span class="h-2.5 w-2.5 shrink-0 rounded-full {DOT[store.connection]}"></span>
						<span class="text-[17px] font-semibold">{store.connection}</span>
					</div>
					<dl class="divide-y divide-black/[.06] text-[13px] dark:divide-white/[.06]">
						<div class="flex gap-3 px-3.5 py-2.5">
							<dt class="w-28 shrink-0 text-muted">host</dt>
							<dd class="min-w-0 flex-1 truncate font-mono">{host}</dd>
						</div>
						<div class="flex gap-3 px-3.5 py-2.5">
							<dt class="w-28 shrink-0 text-muted">stream</dt>
							<dd class="min-w-0 flex-1 font-mono">SSE /api/events</dd>
						</div>
						<div class="flex gap-3 px-3.5 py-2.5">
							<dt class="w-28 shrink-0 text-muted">last event</dt>
							<dd class="min-w-0 flex-1 font-mono">{age}</dd>
						</div>
					</dl>
				</section>

				<section class="grid grid-cols-3 gap-2">
					{#each TILES as tile (tile.label)}
						<div class="rounded-xl border border-hairline bg-card px-3 py-2.5">
							<div class="truncate font-mono text-[13px]">{tile.value}</div>
							<div class="mt-1 text-[11px] text-muted">{tile.label}</div>
						</div>
					{/each}
				</section>

				{#if store.compat?.message}
					<section>
						<h2 class="mb-1.5 px-1 font-mono text-[10.5px] text-muted">herdr says</h2>
						<p class="rounded-xl border border-hairline bg-card px-3.5 py-3 text-[13px] text-body">
							{store.compat.message}
						</p>
					</section>
				{/if}

				<section>
					<h2 class="mb-1.5 px-1 font-mono text-[10.5px] text-muted">banner reference</h2>
					<div class="-mx-4">
						{#each SAMPLES as sample (sample)}
							<ConnectionBanner connection={sample} compat={null} />
						{/each}
					</div>
					<p class="px-1 text-[11.5px] text-faint">
						What each fault looks like on the agents list. Shown here so the copy can be read
						without provoking the fault.
					</p>
				</section>
			</main>
		</div>
	</div>

	{#if treeOpen}
		<div class="fixed inset-0 z-40">
			<!--
				Presentational, as on every other screen: the drawer's own ☰ is the
				labelled way out. `backTo` matches the header's, so the drawer leaves
				room for the same back arrow and its ☰ lands on the header's.
			-->
			<button
				class="no-press absolute inset-0 bg-black/40"
				aria-hidden="true"
				tabindex="-1"
				onclick={() => (treeOpen = false)}
			></button>
			<div class="absolute inset-y-0 left-0 w-[86%] max-w-[320px] shadow-2xl">
				<SessionTree onclose={() => (treeOpen = false)} home backTo="/settings" />
			</div>
		</div>
	{/if}

	<TabBar />
</div>
