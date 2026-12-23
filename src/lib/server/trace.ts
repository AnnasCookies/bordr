import { appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { env } from './env.js';

/**
 * Question timing trace, off unless BORDR_TRACE names a file. One JSON line
 * per event, so a slow or repeating question card can be put on a timeline
 * next to the browser's own `bordr-trace` console lines.
 *
 * The file is created readable only by its owner; one that already exists
 * keeps its own permissions.
 */
export const tracing = () => Boolean(env.BORDR_TRACE);

export function trace(event: string, data: Record<string, unknown>): void {
	const file = env.BORDR_TRACE;
	if (!file) return;
	try {
		appendFileSync(file, JSON.stringify({ t: Date.now(), event, ...data }) + '\n', {
			mode: 0o600
		});
	} catch {
		// A trace that cannot be written must never break the route it watches.
	}
}

/** A short fingerprint of a picker identity, the same one the browser logs. */
export const fingerprint = (identity: string) =>
	identity ? createHash('sha256').update(identity).digest('hex').slice(0, 8) : '';
