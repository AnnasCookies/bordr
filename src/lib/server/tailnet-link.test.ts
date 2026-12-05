import { describe, expect, it } from 'vitest';
import { linkFrom } from './tailnet-link';

const status = {
	Self: { HostName: 'host', TailscaleIPs: ['100.70.1.1'] },
	Peer: {
		a: {
			HostName: 'pixel',
			OS: 'android',
			TailscaleIPs: ['100.70.1.2'],
			CurAddr: '86.1.2.3:41641',
			Relay: 'lhr'
		},
		b: { HostName: 'iphone', OS: 'iOS', TailscaleIPs: ['100.70.1.3'], CurAddr: '', Relay: 'lhr' },
		c: {
			HostName: 'laptop',
			TailscaleIPs: ['100.70.1.4'],
			CurAddr: '',
			PeerRelay: '100.70.1.9:7777',
			Relay: 'lhr'
		}
	}
};

describe('linkFrom', () => {
	it('names the path the asking device is on', () => {
		expect(linkFrom(status, '100.70.1.2')).toMatchObject({
			path: 'direct',
			peer: 'pixel',
			endpoint: '86.1.2.3:41641'
		});
		expect(linkFrom(status, '::ffff:100.70.1.3')).toMatchObject({
			path: 'relay',
			peer: 'iphone',
			relay: 'lhr'
		});
		expect(linkFrom(status, '100.70.1.4')).toMatchObject({ path: 'peer-relay', peer: 'laptop' });
	});

	it('knows this machine and admits a stranger', () => {
		expect(linkFrom(status, '127.0.0.1').path).toBe('local');
		expect(linkFrom(status, '100.70.1.1').path).toBe('local');
		expect(linkFrom(status, '100.99.99.99').path).toBe('unknown');
	});
});

describe('median', () => {
	it('takes the middle sample, so one slow packet does not set the number', async () => {
		const { median } = await import('#lib/link.js');
		expect(median([30, 900, 32])).toBe(32);
		expect(median([10, 20])).toBe(15);
		expect(Number.isNaN(median([]))).toBe(true);
	});
});
