import { describe, expect, it } from 'vitest';
import { copyFileSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileSrc, withSentFiles } from './sent-files';
import type { Adapter, Block, Message } from './types';

/** A one-message adapter, so the decorator is what is under test. */
function stub(blocks: Block[]): Adapter {
	const message: Message = { role: 'assistant', text: '', tools: [], blocks };
	return { resolve: async () => null, parse: () => [message] };
}

function toolBlock(name: string, files: unknown): Block {
	return {
		kind: 'tool',
		name,
		summary: '',
		input: { files },
		result: null,
		diffs: []
	} as Block;
}

/** A real 1x1 PNG on disk, outside any configured file root. */
function png(): string {
	const dir = mkdtempSync(join(tmpdir(), 'bordr-sent-'));
	const path = join(dir, 'shot.png');
	writeFileSync(
		path,
		Buffer.from(
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
			'base64'
		)
	);
	return path;
}

describe('fileSrc', () => {
	it('inlines an image that sits outside every file root', () => {
		// A scratchpad path cannot be served, so carrying it is the only way to
		// show it at all.
		const src = fileSrc(png());
		expect(src?.startsWith('data:image/png;base64,')).toBe(true);
	});

	it('says nothing for a file type with nothing to show', () => {
		expect(fileSrc('/tmp/report.pdf')).toBeNull();
		expect(fileSrc('/tmp/data.csv')).toBeNull();
		expect(fileSrc('/tmp/no-extension')).toBeNull();
	});

	it('says nothing for a file that is not there', () => {
		expect(fileSrc('/tmp/definitely-not-here-9271.png')).toBeNull();
	});

	/**
	 * The path is agent-written text read off this host's disk. A link named
	 * like a picture used to pass the extension check on its NAME and carry
	 * whatever it pointed at to the phone.
	 */
	it('refuses a link named like an image that points at something else', () => {
		const dir = mkdtempSync(join(tmpdir(), 'bordr-sent-link-'));
		const private_ = join(dir, 'credentials');
		writeFileSync(private_, 'not a picture\n');
		const disguised = join(dir, 'x.png');
		symlinkSync(private_, disguised);
		expect(fileSrc(disguised)).toBeNull();
	});

	it('still shows a link that resolves to a real image', () => {
		const dir = mkdtempSync(join(tmpdir(), 'bordr-sent-link-'));
		const link = join(dir, 'latest.png');
		symlinkSync(png(), link);
		expect(fileSrc(link)?.startsWith('data:image/png;base64,')).toBe(true);
	});

	it('refuses relative paths, dot segments and hidden files', () => {
		const real = png();
		expect(fileSrc('shot.png')).toBeNull();
		expect(
			fileSrc(`${real.slice(0, real.lastIndexOf('/'))}/../${real.split('/').slice(-2).join('/')}`)
		).toBeNull();
		// A real hidden file. The rule reads the name of the file actually
		// opened, so a hidden LINK to a visible picture is still a picture.
		const hidden = join(mkdtempSync(join(tmpdir(), 'bordr-sent-')), '.shot.png');
		copyFileSync(real, hidden);
		expect(fileSrc(hidden)).toBeNull();
	});
});

describe('withSentFiles', () => {
	it('adds the picture AFTER the tool row, never instead of it', () => {
		// The row still says which file it was and whether it landed.
		const blocks = withSentFiles(stub([toolBlock('SendUserFile', [png()])])).parse('')[0].blocks!;
		expect(blocks).toHaveLength(2);
		expect(blocks[0].kind).toBe('tool');
		expect(blocks[1].kind).toBe('image');
	});

	it('leaves every other tool alone', () => {
		const blocks = withSentFiles(stub([toolBlock('Read', [png()])])).parse('')[0].blocks!;
		expect(blocks).toHaveLength(1);
	});

	it('survives input that is not the shape it expects', () => {
		for (const files of [undefined, 'a-string', 42, [1, 2], null]) {
			const blocks = withSentFiles(stub([toolBlock('SendUserFile', files)])).parse('')[0].blocks!;
			expect(blocks, String(files)).toHaveLength(1);
		}
	});

	it('drops only the files it cannot show, keeping the rest', () => {
		const blocks = withSentFiles(
			stub([toolBlock('SendUserFile', ['/tmp/gone.pdf', png(), '/tmp/missing.png'])])
		).parse('')[0].blocks!;
		expect(blocks.filter((b) => b.kind === 'image')).toHaveLength(1);
	});
});

describe('withSentFiles budget', () => {
	it('stops inlining once a transcript carries 8 MB of pictures, keeping the newest', () => {
		// A 1.9 MB "png": under the per-file cap, so five of them pass the 8 MB budget.
		const dir = mkdtempSync(join(tmpdir(), 'bordr-sent-big-'));
		const big = join(dir, 'big.png');
		writeFileSync(big, Buffer.alloc(1_900_000));
		const messages: Message[] = Array.from({ length: 5 }, () => ({
			role: 'assistant',
			text: '',
			tools: [],
			blocks: [toolBlock('SendUserFile', [big])]
		}));
		const out = withSentFiles({ resolve: async () => null, parse: () => messages }).parse('');
		const shown = out.map((m) => m.blocks!.some((b) => b.kind === 'image'));
		expect(shown).toEqual([false, true, true, true, true]);
	});
});

describe('remote sent files', () => {
	it('asks only for absolute, unhidden image paths, Windows or POSIX', async () => {
		const { remoteImagePath } = await import('./sent-files');
		for (const ok of ['D:\\work\\shots\\a.png', 'C:/Users/u/b.JPG', '/home/u/shot.webp'])
			expect(remoteImagePath(ok), ok).toBe(true);
		for (const no of [
			'shots\\a.png',
			'D:\\work\\..\\secret.png',
			'/home/u/./a.png',
			'/home/u/.hidden.png',
			'D:\\work\\notes.csv',
			'/home/u/a.png\nrm -rf',
			'\\\\server\\share\\a.png',
			'//server/share/a.png'
		])
			expect(remoteImagePath(no), no).toBe(false);
	});

	it('refuses a path too long to go on a command line with the others', async () => {
		const { remoteImagePath } = await import('./sent-files');
		const ofLength = (length: number) => `/${'a'.repeat(length - 5)}.png`;
		expect(remoteImagePath(ofLength(1024))).toBe(true);
		expect(remoteImagePath(ofLength(1025))).toBe(false);
	});

	it('adds each picture after its tool row, from one fetch and never from this disk', async () => {
		const { withRemoteSentFiles } = await import('./sent-files');
		const local = png();
		const asked: string[][] = [];
		const messages: Message[] = [
			{
				role: 'assistant',
				text: '',
				tools: [],
				blocks: [toolBlock('SendUserFile', ['D:\\work\\a.png', 'D:\\work\\data.csv', local])]
			}
		];
		const [message] = await withRemoteSentFiles(messages, async (paths) => {
			asked.push(paths);
			return new Map([['D:\\work\\a.png', { src: 'data:image/png;base64,AAAA', bytes: 3 }]]);
		});
		expect(asked).toEqual([['D:\\work\\a.png', local]]);
		expect(message.blocks?.map((b) => b.kind)).toEqual(['tool', 'image']);
	});

	it('spends the byte budget on the newest pictures first', async () => {
		const { withRemoteSentFiles } = await import('./sent-files');
		const messages: Message[] = Array.from({ length: 6 }, (_, i) => ({
			role: 'assistant' as const,
			text: '',
			tools: [],
			blocks: [toolBlock('SendUserFile', [`/shots/${i}.png`])]
		}));
		const out = await withRemoteSentFiles(
			messages,
			async (paths) =>
				new Map(paths.map((p) => [p, { src: 'data:image/png;base64,AAAA', bytes: 1_500_000 }]))
		);
		const shown = out.map((m) => m.blocks?.some((b) => b.kind === 'image'));
		// 8 MB of budget, 1.5 MB each: the newest five fit, the oldest does not.
		expect(shown).toEqual([false, true, true, true, true, true]);
	});

	it('asks for nothing when no picture was sent', async () => {
		const { withRemoteSentFiles } = await import('./sent-files');
		const messages: Message[] = [{ role: 'assistant', text: 'hi', tools: [], blocks: [] }];
		let asked = false;
		expect(
			await withRemoteSentFiles(messages, async () => {
				asked = true;
				return new Map();
			})
		).toBe(messages);
		expect(asked).toBe(false);
	});
});
