import type { RequestHandler } from './$types';

/** Nothing to compute and nothing to send: the time a phone waits on this is the link. */
export const GET: RequestHandler = () =>
	new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
