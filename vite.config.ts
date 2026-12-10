import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import adapter from '@sveltejs/adapter-bun';
import type { Adapter } from '@sveltejs/kit';
import { sveltekit } from '@sveltejs/kit/vite';
import { EMITTED_HANDOFF, putBack, walk } from './scripts/assets-attic.ts';

/**
 * The hash of the theme script in app.html.
 *
 * SvelteKit's `mode: 'hash'` covers the scripts IT injects; one written into
 * app.html by hand is not among them, so the CSP blocked it silently — the
 * page kept painting light before hydration and nothing said why. Computed
 * from the file rather than pasted, so editing the script cannot leave a stale
 * hash behind and re-break it.
 */
function inlineScriptHash(): `sha256-${string}` {
	const html = readFileSync('src/app.html', 'utf8');
	const body = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? '';
	return `sha256-${createHash('sha256').update(body).digest('base64')}`;
}

/**
 * The Bun adapter, with the previous builds' hashed chunks folded in first.
 *
 * @sveltejs/adapter-bun serves only the files it lists at build time, so the
 * chunks scripts/assets-attic.ts keeps for pages still open on an old build
 * have to be in SvelteKit's client output before the adapter reads it — put
 * back afterwards, they 404. What the build emitted is recorded first, so the
 * attic still retires old chunks on their own clock.
 */
function withAttic(inner: Adapter, out: string): Adapter {
	return {
		...inner,
		async adapt(builder) {
			const immutable = join(builder.getClientDirectory(), '_app', 'immutable');
			const emitted = await walk(immutable);
			await putBack(immutable);
			await inner.adapt(builder);
			await writeFile(join(out, EMITTED_HANDOFF), JSON.stringify(emitted));
		}
	};
}

const out = process.env.BORDR_BUILD_OUT ?? 'build';

export default defineConfig({
	plugins: [
		tailwindcss(),
		sveltekit({
			// SvelteKit emits hashes for its own inline hydration script; a
			// hand-rolled script-src 'self' header blocks it and the app never
			// hydrates (which looked exactly like "stuck reconnecting").
			csp: {
				mode: 'hash',
				directives: {
					'default-src': ['self'],
					'img-src': ['self', 'data:', 'blob:'],
					'style-src': ['self', 'unsafe-inline'],
					'script-src': ['self', inlineScriptHash()],
					'connect-src': ['self'],
					'frame-ancestors': ['none'],
					'object-src': ['none'],
					'base-uri': ['self'],
					'form-action': ['self']
				}
			},
			// The hook in src/hooks.server.ts does this check itself, by host
			// rather than full origin: the Bun adapter assumes https when it
			// has no PROTOCOL_HEADER, so the built-in check refused every form
			// POST on a plain-HTTP loopback run. Do not remove the hook's check.
			csrf: { trustedOrigins: ['*'] },
			// The installed app stays open for days and swaps pages without a
			// reload, so a deploy never reached a phone until the app was
			// closed: it kept running the old bundle and showed the old bugs.
			// Polling version.json makes the next navigation a full load and
			// lets the layout offer a reload as soon as a build lands.
			version: { pollInterval: 30_000 },
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},

			// Overridable so the e2e suite can build somewhere else: it used to
			// rebuild ./build under the live service, which then lazy-loaded
			// route chunks that no longer existed and answered 500 on every
			// page but the one already in memory.
			// precompress: gzip and brotli copies of every client file, served by
			// accept-encoding. Nothing between here and the phone compresses.
			adapter: withAttic(adapter({ out, precompress: true }), out)
		})
	],
	test: {
		expect: { requireAssertions: true },
		// `globalSetup`, not `globalTeardown`: Vitest has no such option, and an
		// unknown key is accepted in silence, so the sweep simply never ran.
		globalSetup: ['./vitest.teardown.ts'],
		projects: [
			{
				extends: './vite.config.ts',
				test: {
					name: 'server',
					environment: 'node',
					// Never let a test touch the running service's state.
					env: {
						BORDR_DATA_DIR: join(tmpdir(), `bordr-test-${process.pid}`),
						// Scope lookups must not inspect the host's real inherited machine state.
						HERDR_ENDPOINTS: join(tmpdir(), `bordr-test-${process.pid}`, 'absent-endpoints.json'),
						XDG_STATE_HOME: join(tmpdir(), `bordr-test-${process.pid}`, 'state'),
						// Nor the host's live herdr-core: an unset HERDR_SOCKET prefers it.
						HC_SOCKET: join(tmpdir(), `bordr-test-${process.pid}`, 'absent-core.sock')
					},
					include: ['src/**/*.{test,spec}.{js,ts}'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	}
});
