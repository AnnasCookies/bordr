import { json } from '@sveltejs/kit';
import { bareIp, linkFor } from '#lib/server/tailnet-link.js';
import type { RequestHandler } from './$types';

/**
 * How the device asking reaches this machine: direct, or through a relay.
 *
 * `tailscale serve` proxies from loopback and names the real client in
 * X-Forwarded-For. That header is believed only from loopback, or over the
 * unix socket the shipped units listen on; anything else could write in
 * whatever address it liked.
 */
export const GET: RequestHandler = async ({ request, getClientAddress }) => {
	// The shipped units listen on a unix socket, where adapter-bun gives no peer
	// address; only tailscaled can reach that 0700 socket, so its header stands.
	const peer = getClientAddress();
	const direct = peer ? bareIp(peer) : '';
	const trusted = !peer || direct === '127.0.0.1' || direct === '::1';
	// A proxy appends the address it saw, so the last entry is the one it vouches for.
	const forwarded = request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim();
	const client = trusted && forwarded ? forwarded : direct;
	return json(await linkFor(client), { headers: { 'cache-control': 'no-store' } });
};
