import { afterAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A configured root, so the "serve it from /raw" branch is the one taken.
const ROOT = mkdtempSync(join(tmpdir(), 'bordr-root-'));
vi.mock('#lib/server/env.js', () => ({ env: { BORDR_FILE_ROOTS: `r:${ROOT}` } }));
const { fileSrc } = await import('./sent-files');

const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
);

afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

describe('fileSrc inside a file root', () => {
	it('links a plain path through /raw', () => {
		mkdirSync(join(ROOT, 'shots'), { recursive: true });
		writeFileSync(join(ROOT, 'shots', 'a.png'), PNG);
		expect(fileSrc(join(ROOT, 'shots', 'a.png'))).toBe('/raw/r/shots/a.png');
	});

	it('inlines a picture under a dot-folder, which /raw would refuse', () => {
		const dir = join(ROOT, '.claude', 'worktrees', 'x', '.shots');
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, 'b.png'), PNG);
		expect(fileSrc(join(dir, 'b.png'))?.startsWith('data:image/png;base64,')).toBe(true);
	});
});
