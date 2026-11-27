import { createHash } from 'node:crypto';
import { paneTree } from '#lib/server/herdr/tree.js';
import { machineStates } from '#lib/server/herdr/connections.js';
import { knownMachineLabels } from '#lib/server/herdr/machines.js';
import type { RequestHandler } from './$types';

/**
 * The session tree, for the desktop sidebar.
 *
 * Separate from /api/agents rather than folded into it: the phone's list is
 * about agents that need you, and adding every shell pane to it would bury
 * that. This endpoint answers a different question — what is open.
 */
export const GET: RequestHandler = async ({ request }) => {
	// Machines are informational: herdr's socket has no machine concept, so
	// bordr serves this host's panes and can only name the others.
	const machines = machineStates();
	// herdr knows hosts bordr has not been allowed to reach: say so, rather
	// than leaving a sidebar that quietly omits the machines you use daily.
	// Names only — nothing here is connected to.
	const offered = machines.length === 0 ? knownMachineLabels() : [];
	const body = JSON.stringify({ workspaces: await paneTree(), machines, offered });
	// Polled every five seconds and almost always unchanged: answer that with
	// an empty 304 instead of the whole tree again.
	const etag = `"${createHash('sha256').update(body).digest('base64url').slice(0, 24)}"`;
	const headers = { etag, 'cache-control': 'private, no-cache' };
	if (request.headers.get('if-none-match') === etag) {
		return new Response(null, { status: 304, headers });
	}
	return new Response(body, {
		headers: { ...headers, 'content-type': 'application/json; charset=utf-8' }
	});
};
