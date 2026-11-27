import { json } from '@sveltejs/kit';
import { bareIp, linkFor } from '#lib/server/tailnet-link.js';
import type { RequestHandler } from './$types';

/**
 * How the device asking reaches this machine: direct, or through a relay.
 *
 * `tailscale serve` proxies from loopback and names the real client in
 * X-Forwarded-For. That header is believed only from loopback; anything else
 * could write in whatever address it liked.
 */
export const GET: RequestHandler = async ({ request, getClientAddress }) => {
	const direct = bareIp(getClientAddress());
	const loopback = direct === '127.0.0.1' || direct === '::1';
	const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
	const client = loopback && forwarded ? forwarded : direct;
	return json(await linkFor(client), { headers: { 'cache-control': 'no-store' } });
};
