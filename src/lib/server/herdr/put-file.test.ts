import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HerdrClient, HerdrRequestError } from './client';
import { CoreClient } from './core';
import { putFile } from './index';

const remote = vi.hoisted(() => ({ client: null as HerdrClient | null }));
vi.mock('./machines', () => ({ listMachines: () => [], setCoreMachines: () => {} }));
vi.mock('./connections', () => ({
	ensureConnection: async () => ({ error: null, client: remote.client })
}));

beforeEach(() => {
	remote.client = null;
});

describe('putFile', () => {
	it('rejects a classic (non-core) client as unsupported and sends no request', async () => {
		const classic = new HerdrClient('/tmp/classic.sock', undefined, 'scope-1');
		const request = vi.spyOn(classic, 'request');
		remote.client = classic;

		await expect(
			putFile('mac~t1', 'shot.png', Buffer.from([1, 2, 3]), 'scope-1')
		).rejects.toMatchObject({
			name: HerdrRequestError.name,
			code: 'unsupported'
		});
		expect(request).not.toHaveBeenCalled();
	});

	it('rejects with 409 when sourceScope has changed and sends no request', async () => {
		const core = new CoreClient('/tmp/core.sock', undefined, 'scope-2', 'mac');
		const request = vi.spyOn(core, 'request');
		remote.client = core;

		await expect(
			putFile('mac~t1', 'shot.png', Buffer.from([1, 2, 3]), 'scope-1')
		).rejects.toMatchObject({ status: 409 });
		expect(request).not.toHaveBeenCalled();
	});

	it('returns the path the file landed at on a core client', async () => {
		const core = new CoreClient('/tmp/core.sock', undefined, 'scope-1', 'mac');
		const request = vi.spyOn(core, 'request').mockResolvedValueOnce({ path: '/remote/shot.png' });
		remote.client = core;

		expect(await putFile('mac~t1', 'shot.png', Buffer.from([1, 2, 3]), 'scope-1')).toBe(
			'/remote/shot.png'
		);
		expect(request).toHaveBeenCalledWith(
			'pane.put_file',
			{ pane_id: 't1', name: 'shot.png', data: Buffer.from([1, 2, 3]).toString('base64') },
			60_000
		);
	});
});
