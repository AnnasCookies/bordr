import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CoreClient } from '#lib/server/herdr/core.js';
import { HerdrRequestError } from '#lib/server/herdr/client.js';
import { coreCall } from '#lib/server/herdr/core-wire.js';
import type { Machine } from '#lib/server/herdr/machines.js';

const fixture = vi.hoisted(() => ({
	request: vi.fn(async (method: string) =>
		method === 'workspace.create' ? { workspace: { workspace_id: 'w1' } } : {}
	),
	clientFor: vi.fn(),
	listMachines: vi.fn<() => Machine[]>(),
	waitForActiveAgent: vi.fn(async () => true)
}));
vi.mock('#lib/server/herdr/index.js', () => ({
	getClient: () => ({ request: fixture.request }),
	clientFor: fixture.clientFor,
	HerdrRequestError,
	sendText: vi.fn(),
	rawAgent: vi.fn(),
	readVisible: async () => '',
	sendKeys: vi.fn(),
	settleScreen: async () => {},
	waitForActiveAgent: fixture.waitForActiveAgent
}));
vi.mock('#lib/server/herdr/machines.js', () => ({
	listMachines: fixture.listMachines,
	refreshCoreMachines: vi.fn()
}));
vi.mock('#lib/server/herdr/core-wire.js', () => ({
	coreCall: vi.fn()
}));
vi.mock('#lib/server/herdr/workspace-pane.js', () => ({
	waitForWorkspacePane: async () => 'w1:p1'
}));

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(coreCall).mockReset();
	vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

it.each([
	[undefined, null],
	['', null],
	['   ', null],
	['My project', 'My project'],
	['  My project  ', 'My project']
])(
	'lets herdr choose the workspace name unless a label is supplied: %s',
	async (label, expected) => {
		const { POST } = await import('./+server');
		const pending = POST({
			request: new Request('http://fixture/api/agents/new', {
				method: 'POST',
				body: JSON.stringify({ kind: 'claude', label })
			})
		} as never);
		await vi.advanceTimersByTimeAsync(1500);
		const response = await pending;
		expect(await response.json()).toEqual({ ok: true, paneId: 'w1:p1' });
		expect(fixture.request).toHaveBeenCalledWith('workspace.create', {
			cwd: null,
			label: expected,
			focus: false
		});
		// Naming a workspace is independent of the strict agent.start machine name.
		expect(fixture.request).toHaveBeenCalledWith(
			'agent.start',
			expect.objectContaining({ name: expected ? 'my-project' : 'claude' })
		);
	}
);

const host: Machine = {
	id: 'tm-dev',
	label: 'Dev',
	target: 'tm-dev',
	session: 'core',
	enabled: true,
	core: { socket: '/fixture/core.sock', state: 'connected' }
};

async function post(body: Record<string, unknown>) {
	const { POST } = await import('./+server');
	return POST({
		request: new Request('http://fixture/api/agents/new', {
			method: 'POST',
			body: JSON.stringify(body)
		})
	} as never);
}

it.each([
	['unknown', [host], 'Select a known herdr-core machine'],
	['tm-dev', [{ ...host, core: undefined }], 'Select a known herdr-core machine'],
	[
		'tm-dev',
		[{ ...host, core: { socket: '/fixture/core.sock', state: 'unreachable' } }],
		'Dev is not connected'
	]
] as const)(
	'rejects machine %s when it cannot be used for remote starts',
	async (id, list, message) => {
		fixture.listMachines.mockReturnValue([...list]);
		await expect(post({ kind: 'codex', machineId: id })).rejects.toMatchObject({
			status: 400,
			body: { message }
		});
		expect(fixture.clientFor).not.toHaveBeenCalled();
		expect(coreCall).not.toHaveBeenCalled();
	}
);

it('offers only enabled and connected core machines', async () => {
	fixture.listMachines.mockReturnValue([
		host,
		{ ...host, id: 'disabled', enabled: false },
		{ ...host, id: 'old', core: undefined },
		{ ...host, id: 'offline', core: { socket: '/fixture/core.sock', state: 'unreachable' } }
	]);
	const { GET } = await import('./+server');
	const response = await GET({} as never);
	expect(await response.json()).toEqual({ machines: [{ id: 'tm-dev', label: 'Dev' }] });
});

it('refuses remote OMP before running a command on the machine', async () => {
	fixture.listMachines.mockReturnValue([host]);
	await expect(post({ kind: 'omp', machineId: 'tm-dev' })).rejects.toMatchObject({
		status: 400,
		body: { message: expect.stringContaining('local startup extension') }
	});
	expect(coreCall).not.toHaveBeenCalled();
});

it('starts Codex in the remote shell and returns the remote pane address', async () => {
	fixture.listMachines.mockReturnValue([host]);
	fixture.clientFor.mockResolvedValue(
		new CoreClient('/fixture/core.sock', undefined, '', 'tm-dev')
	);
	vi.mocked(coreCall).mockImplementation(async (_socket, method) => {
		if (method === 'machine.exec') {
			return { code: 0, stdout: Buffer.from('/remote/home\0/remote/home/repo').toString('base64') };
		}
		if (method === 'terminal.run') return { address: 'tm-dev/t3' };
		return {};
	});

	const response = await post({ kind: 'codex', machineId: 'tm-dev', cwd: '~/repo' });

	expect(await response.json()).toEqual({ ok: true, paneId: 'tm-dev~t3' });
	expect(coreCall).toHaveBeenCalledWith(
		'/fixture/core.sock',
		'terminal.run',
		expect.objectContaining({ on: 'tm-dev', cwd: '/remote/home/repo', argv: undefined }),
		60_000
	);
	expect(coreCall).toHaveBeenCalledWith(
		'/fixture/core.sock',
		'terminal.send',
		{ terminal: 'tm-dev/t3', text: 'codex --no-daemon' },
		undefined
	);
	expect(fixture.waitForActiveAgent).toHaveBeenCalledWith('tm-dev~t3');
	expect(fixture.request).not.toHaveBeenCalled();
});

it.each([
	['claude', ['--settings', 'x; id']],
	['claude; id', []]
])('types nothing on another machine for %s %j', async (kind, args) => {
	vi.mocked(coreCall).mockResolvedValue({});
	const client = new CoreClient('/fixture/core.sock', undefined, '', 'tm-dev');
	await expect(client.startAgent(kind, '/remote/home', args)).rejects.toMatchObject({
		code: 'unsupported'
	});
	const methods = vi.mocked(coreCall).mock.calls.map(([, method]) => method);
	expect(methods).not.toContain('terminal.run');
	expect(methods).not.toContain('terminal.send');
});

it('says where to look when a remote agent never becomes ready', async () => {
	fixture.listMachines.mockReturnValue([host]);
	fixture.clientFor.mockResolvedValue(
		new CoreClient('/fixture/core.sock', undefined, '', 'tm-dev')
	);
	fixture.waitForActiveAgent.mockResolvedValueOnce(false);
	vi.mocked(coreCall).mockImplementation(async (_socket, method) => {
		if (method === 'machine.exec') {
			return { code: 0, stdout: Buffer.from('/remote/home\0/remote/home').toString('base64') };
		}
		return method === 'terminal.run' ? { address: 'tm-dev/t3' } : {};
	});
	await expect(post({ kind: 'grok', machineId: 'tm-dev' })).rejects.toMatchObject({
		status: 504,
		body: { message: expect.stringMatching(/may not be installed there.*check pane tm-dev~t3/) }
	});
});
