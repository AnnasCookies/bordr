import { describe, expect, it, vi } from 'vitest';
import { GET } from './+server';

const asked: string[] = [];
vi.mock('#lib/server/tailnet-link.js', async (importOriginal) => {
	const real = await importOriginal<typeof import('#lib/server/tailnet-link.js')>();
	return {
		...real,
		linkFor: async (ip: string) => {
			asked.push(ip);
			return { path: 'unknown', reason: 'test' };
		}
	};
});

async function ask(peer: string | undefined, forwarded?: string) {
	asked.length = 0;
	const request = new Request('http://bordr.test/api/link', {
		headers: forwarded ? { 'x-forwarded-for': forwarded } : {}
	});
	const res = await GET({ request, getClientAddress: () => peer } as unknown as Parameters<
		typeof GET
	>[0]);
	return { status: res.status, client: asked[0] };
}

describe('/api/link', () => {
	it('answers over the unix socket, where there is no peer address, and believes the proxy there', async () => {
		expect(await ask(undefined, '100.70.1.5')).toEqual({ status: 200, client: '100.70.1.5' });
		expect(await ask(undefined)).toEqual({ status: 200, client: '' });
	});

	it('believes the forwarded address only from loopback, and takes the entry the proxy added', async () => {
		expect((await ask('127.0.0.1', '1.2.3.4, 100.70.1.5')).client).toBe('100.70.1.5');
		expect((await ask('::1', '100.70.1.5')).client).toBe('100.70.1.5');
		expect((await ask('100.70.1.6', '100.70.1.5')).client).toBe('100.70.1.6');
	});
});
