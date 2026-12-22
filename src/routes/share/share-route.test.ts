import { existsSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isRedirect } from '@sveltejs/kit';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { POST } from './+server';

let dir: string;
let savedDataDir: string | undefined;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'bordr-share-'));
	savedDataDir = process.env.BORDR_DATA_DIR;
	process.env.BORDR_DATA_DIR = dir;
});

afterEach(() => {
	if (savedDataDir === undefined) delete process.env.BORDR_DATA_DIR;
	else process.env.BORDR_DATA_DIR = savedDataDir;
	rmSync(dir, { recursive: true, force: true });
});

async function share(files: File[]): Promise<string[]> {
	const body = new FormData();
	for (const file of files) body.append('file', file);
	const request = new Request('http://x/share', { method: 'POST', body });
	try {
		await POST({ request } as never);
	} catch (e) {
		if (!isRedirect(e)) throw e;
		expect(e.status).toBe(303);
		const shared = new URL(e.location, 'http://x').searchParams.get('shared');
		return shared ? shared.split(',') : [];
	}
	throw new Error('expected /share to redirect');
}

const photo = (name: string) => new File([new Uint8Array([1, 2, 3])], name, { type: 'image/png' });

it('prunes an original older than the cutoff on a later share and keeps a recent one', async () => {
	const uploads = join(dir, 'uploads');
	const [stale, recent] = await share([photo('old.png'), photo('recent.png')]);
	expect(stale).toBeTruthy();
	expect(recent).toBeTruthy();

	const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
	utimesSync(join(uploads, stale), eightDaysAgo, eightDaysAgo);

	const [fresh] = await share([photo('new.png')]);
	expect(fresh).toBeTruthy();

	expect(existsSync(join(uploads, stale))).toBe(false);
	expect(existsSync(join(uploads, recent))).toBe(true);
	expect(existsSync(join(uploads, fresh))).toBe(true);
});
