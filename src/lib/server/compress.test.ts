import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { acceptsGzip, compress } from './compress';

const big = JSON.stringify({ messages: Array.from({ length: 200 }, (_, i) => `message ${i}`) });
const req = (encoding: string | null, method = 'GET') =>
	new Request('http://bordr.test/api/agents/t1', {
		method,
		headers: encoding === null ? {} : { 'accept-encoding': encoding }
	});
const json = (body: string | null, status = 200, extra: Record<string, string> = {}) =>
	new Response(body, {
		status,
		headers: { 'content-type': 'application/json; charset=utf-8', ...extra }
	});

describe('acceptsGzip', () => {
	it('reads the header the way browsers send it, and honours q=0', () => {
		expect(acceptsGzip('gzip, deflate, br, zstd')).toBe(true);
		expect(acceptsGzip('br;q=1.0, gzip;q=0.8')).toBe(true);
		expect(acceptsGzip('gzip;q=0')).toBe(false);
		expect(acceptsGzip('br')).toBe(false);
		expect(acceptsGzip(null)).toBe(false);
	});
});

describe('compress', () => {
	it('gzips a JSON reply and the bytes come back the same', async () => {
		const out = compress(req('gzip, br'), json(big, 200, { etag: '"abc"' }));
		expect(out.headers.get('content-encoding')).toBe('gzip');
		expect(out.headers.get('vary')).toContain('accept-encoding');
		expect(out.headers.get('etag')).toBe('"abc"');
		const bytes = new Uint8Array(await out.arrayBuffer());
		expect(bytes.length).toBeLessThan(big.length);
		expect(gunzipSync(bytes).toString()).toBe(big);
	});

	it('leaves alone what must not or need not be compressed', () => {
		const sse = new Response('data: 1\n\n'.repeat(500), {
			headers: { 'content-type': 'text/event-stream' }
		});
		const cases: Array<[Request, Response]> = [
			[req(null), json(big)],
			[req('gzip', 'HEAD'), json(big)],
			[req('gzip'), json(null, 304)],
			[req('gzip'), json('{}', 200, { 'content-length': '2' })],
			[req('gzip'), json(big, 200, { 'content-encoding': 'br' })],
			[req('gzip'), sse],
			[
				req('gzip'),
				new Response(new Uint8Array(4096), { headers: { 'content-type': 'image/png' } })
			]
		];
		for (const [request, response] of cases) expect(compress(request, response)).toBe(response);
	});
});
