import { execFile } from 'node:child_process';

import type { Link } from '#lib/link.js';

export type { Link, LinkPath } from '#lib/link.js';

type Node = {
	HostName?: string;
	OS?: string;
	TailscaleIPs?: string[];
	CurAddr?: string;
	Relay?: string;
	PeerRelay?: string;
};

type Status = { Self?: Node; Peer?: Record<string, Node> };

/** `::ffff:100.x.y.z` is an IPv4 address wearing IPv6 clothes. */
export function bareIp(ip: string): string {
	return ip.trim().replace(/^::ffff:/i, '');
}

export function linkFrom(status: Status, clientIp: string): Link {
	const ip = bareIp(clientIp);
	if (ip === '127.0.0.1' || ip === '::1' || status.Self?.TailscaleIPs?.includes(ip)) {
		return { path: 'local', peer: status.Self?.HostName };
	}
	const peer = Object.values(status.Peer ?? {}).find((node) => node.TailscaleIPs?.includes(ip));
	if (!peer) return { path: 'unknown', reason: 'not a device on this tailnet' };
	const named = { peer: peer.HostName, os: peer.OS || undefined, relay: peer.Relay || undefined };
	if (peer.CurAddr) return { path: 'direct', ...named, endpoint: peer.CurAddr };
	if (peer.PeerRelay) return { path: 'peer-relay', ...named, endpoint: peer.PeerRelay };
	if (peer.Relay) return { path: 'relay', ...named };
	return { path: 'unknown', ...named, reason: 'Tailscale has no path to it yet' };
}

/** Polled by an open settings page: one `tailscale status` call serves a few seconds. */
const CACHE_MS = 2000;
/** A failure is kept longer, so a broken `tailscale` is not started on every request. */
const FAILED_MS = 10_000;
let cached: { at: number; ttl: number; status: Promise<Status> } | null = null;

function tailscaleStatus(): Promise<Status> {
	if (cached && Date.now() - cached.at < cached.ttl) return cached.status;
	const status = new Promise<Status>((resolve, reject) => {
		execFile(
			'tailscale',
			['status', '--json'],
			{ timeout: 3000, maxBuffer: 8 * 1024 * 1024 },
			(error, stdout) => {
				if (error) return reject(error);
				try {
					resolve(JSON.parse(stdout) as Status);
				} catch (parse) {
					reject(parse);
				}
			}
		);
	});
	cached = { at: Date.now(), ttl: CACHE_MS, status };
	status.catch(() => {
		// The 3 s timeout outlasts the 2 s cache: a newer call may own the slot by now.
		if (cached?.status === status) cached = { at: Date.now(), ttl: FAILED_MS, status };
	});
	return status;
}

export async function linkFor(clientIp: string): Promise<Link> {
	try {
		return linkFrom(await tailscaleStatus(), clientIp);
	} catch (error) {
		const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
		return {
			path: ['127.0.0.1', '::1'].includes(bareIp(clientIp)) ? 'local' : 'unknown',
			reason: missing ? 'tailscale is not installed here' : 'tailscale status failed'
		};
	}
}
