/**
 * How the device asking reaches the bordr machine over Tailscale.
 *
 * `direct` is a peer-to-peer path (`endpoint` is the address it uses);
 * `peer-relay` goes through another of your own tailnet nodes; `relay` goes
 * through one of Tailscale's DERP servers (`relay` names its region, such as
 * `lhr`), which is the slow one. `local` is the bordr machine itself, and
 * `unknown` is a client Tailscale does not list, or no Tailscale at all.
 */
export type LinkPath = 'direct' | 'peer-relay' | 'relay' | 'local' | 'unknown';

export type Link = {
	path: LinkPath;
	peer?: string;
	os?: string;
	relay?: string;
	endpoint?: string;
	reason?: string;
};

export function linkLabel(link: Link | null): string {
	if (!link) return 'checking…';
	switch (link.path) {
		case 'direct':
			return 'Direct';
		case 'peer-relay':
			return 'Via your own relay node';
		case 'relay':
			return link.relay ? `Via Tailscale relay (${link.relay})` : 'Via Tailscale relay';
		case 'local':
			return 'This computer';
		default:
			return 'Unknown';
	}
}

/** The middle of a few pings: one slow packet should not set the number. */
export function median(samples: number[]): number {
	if (samples.length === 0) return NaN;
	const sorted = [...samples].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
