import { expect, test, type Page, type Route } from '@playwright/test';
import { codexAdapter } from '../src/lib/server/transcript/codex';
import { pickerIdentity } from '../src/lib/picker-shortcut';

test.beforeEach(({ page }) => {
	page.on('pageerror', (error) => {
		throw error;
	});
});
const stamp = Date.now();
const agents = ['a', 'b', 'c'].map((paneId) => ({
	paneId,
	agent: 'pi',
	title: `Fixture ${paneId}`,
	status: 'working',
	cwd: '/fixture',
	seq: 1,
	readScope: '',
	workspaceId: 'w',
	workspaceLabel: 'Fixture',
	tabId: paneId === 'b' ? 't2' : 't1',
	tabLabel: 'Fixture'
}));
const workspaces = [
	{
		workspaceId: 'w',
		label: 'Fixture',
		machineId: '',
		machineLabel: '',
		tabs: [
			{
				tabId: 't1',
				workspaceId: 'w',
				number: 1,
				label: 'Split',
				panes: ['a', 'c', 'shell'].map((paneId) => ({
					...agents[0],
					paneId,
					hasAgent: paneId !== 'shell',
					tabId: 't1',
					focused: paneId === 'a'
				}))
			},
			{
				tabId: 't2',
				workspaceId: 'w',
				number: 2,
				label: 'Other',
				panes: [{ ...agents[1], hasAgent: true }]
			}
		]
	}
];

async function fixture(
	page: Page,
	prefs: Record<string, unknown> = {},
	fleet: typeof agents = agents,
	initialDelay = 50
) {
	const state = {
		details: 0,
		detailSeq: 1,
		readScope: '',
		conditionalDetails: false,
		detail304s: 0,
		readStatus: 200,
		/** Whether the pane asks for a password, in both the terminal read and the detail. */
		readSecret: false,
		reads: [] as Array<{ paneId: string; seq: number; scope: string }>,
		operations: [] as string[],
		agentData: fleet,
		treeData: workspaces,
		multi: false,
		typeCalls: [] as { pane: string; text: string }[],
		typeDelay: null as Promise<void> | null,
		typeStatus: 200,
		keyPanes: [] as string[],
		promptCalls: [] as string[],
		promptDelay: null as Promise<void> | null,
		promptStatus: 200,
		command: null as { name: string; message: string } | null,
		controlDelay: null as Promise<void> | null,
		controlCalls: 0,
		controlBodies: [] as Array<{
			action:
				| 'focus'
				| 'rename'
				| 'close'
				| 'swap-focused'
				| 'split-right'
				| 'split-down'
				| 'zoom'
				| 'right-click-pane'
				| 'right-click-herdr';
			scope: 'pane' | 'tab' | 'workspace';
			id: string;
			label: string;
		}>,
		extraBlocks: [] as unknown[],
		followingBlocks: [] as unknown[],
		userMessages: [] as string[],
		rollout: '',
		trees: 0,
		selected: 1,
		options: [
			{ index: 1, label: 'One' },
			{ index: 2, label: 'Two' },
			{ index: 3, label: 'Other', writeIn: true }
		],
		picker: true,
		/** A snapshot-rendered pane, the only kind that offers scrollback. */
		degraded: 'none',
		question: 'Choose a fixture',
		keys: [] as string[][],
		answers: [] as {
			index?: number;
			submit?: boolean;
			text?: string;
			dialog?: string;
			scope?: string;
		}[],
		keyDelay: null as Promise<void> | null,
		answerDelay: null as Promise<void> | null,
		answerStatus: 200,
		missingPanes: new Set<string>(),
		children: [
			{
				id: 'agent-finished',
				agentType: 'Finished fixture',
				description: 'done',
				entries: 3,
				done: true,
				lastAt: stamp,
				toolUseId: 't',
				parentAgentId: '',
				spawnDepth: 1
			}
		]
	};
	await page.addInitScript(
		({ agents, prefs, initialDelay }) => {
			localStorage.setItem(
				'bordr-prefs',
				JSON.stringify({
					v: 2,
					subagentStrip: 'all',
					splitLayout: false,
					tabStrip: 'off',
					bubbles: true,
					...prefs
				})
			);
			class FixtureSource extends EventTarget {
				static OPEN = 1;
				static CLOSED = 2;
				readyState = 1;
				onerror = null;
				constructor() {
					super();
					window.addEventListener('fixture-core', () =>
						this.dispatchEvent(
							new MessageEvent('compat', { data: JSON.stringify({ backend: 'core', level: 'ok' }) })
						)
					);
					window.addEventListener('fixture-agents', (event) =>
						this.dispatchEvent(
							new MessageEvent('agents', { data: JSON.stringify((event as CustomEvent).detail) })
						)
					);
					setTimeout(
						() => this.dispatchEvent(new MessageEvent('agents', { data: JSON.stringify(agents) })),
						initialDelay
					);
				}
				close() {}
			}
			Object.defineProperty(window, 'EventSource', { value: FixtureSource });
		},
		{ agents: fleet, prefs, initialDelay }
	);
	await page.route('**/api/**', async (route) => {
		const url = new URL(route.request().url());
		const path = decodeURIComponent(url.pathname);
		const respond = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
			route.fulfill({
				status,
				contentType: 'application/json',
				headers,
				body: JSON.stringify(body)
			});
		if (path === '/api/panes') {
			state.trees++;
			return respond({ workspaces: state.treeData });
		}
		if (path === '/api/agents') return respond({ agents: state.agentData });
		if (path === '/api/read-state' && route.request().method() === 'POST') {
			state.reads.push(route.request().postDataJSON());
			return respond({ ok: true }, state.readStatus);
		}
		if (path === '/api/control') {
			state.controlCalls++;
			state.controlBodies.push(route.request().postDataJSON());
			await state.controlDelay;
			return respond({ ok: true });
		}
		if (path.endsWith('/keys')) {
			state.operations.push('keys:start');
			state.keyPanes.push(path.split('/')[3]);
			state.keys.push(route.request().postDataJSON().keys);
			await state.keyDelay;
			state.operations.push('keys:end');
			state.selected = 2;
			return respond({ ok: true });
		}
		if (path.endsWith('/answer')) {
			state.operations.push('answer:start');
			state.answers.push(route.request().postDataJSON());
			await state.answerDelay;
			state.operations.push('answer:end');
			return respond({ outcome: 'accepted', message: 'fixture refusal' }, state.answerStatus);
		}
		if (path.endsWith('/type')) {
			state.operations.push('type:start');
			state.typeCalls.push({ pane: path.split('/')[3], text: route.request().postDataJSON().text });
			await state.typeDelay;
			state.operations.push('type:end');
			return respond({ message: 'fixture type refusal' }, state.typeStatus);
		}
		if (path.endsWith('/prompt') || path.endsWith('/image')) {
			state.promptCalls.push(path);
			await state.promptDelay;
			if (state.promptStatus !== 200)
				return respond({ message: 'Not confirmed yet. It may still arrive.' }, state.promptStatus);
			return respond({ ok: true, command: state.command });
		}
		if (path.endsWith('/watch')) return respond({ watched: false });
		if (path.endsWith('/read'))
			return respond({ text: 'fixture terminal\nline two', secret: state.readSecret });
		if (/\/api\/agents\/[^/]+$/.test(path)) {
			state.details++;
			const paneId = path.split('/').at(-1)!;
			if (state.missingPanes.has(paneId)) return respond({ message: 'no pane' }, 404);
			if (
				state.conditionalDetails &&
				route.request().headers()['if-none-match'] === '"fixture-detail"'
			) {
				state.detail304s++;
				return route.fulfill({ status: 304, headers: { etag: '"fixture-detail"' }, body: '' });
			}
			return respond(
				{
					...(agents.find((a) => a.paneId === paneId) ?? agents[0]),
					paneId,
					seq: state.detailSeq,
					readScope: state.readScope,
					paneCwd: '/fixture',
					branch: '',
					ahead: 0,
					behind: 0,
					branchUrl: '',
					pull: null,
					model: 'fixture-model',
					messages: [
						...codexAdapter.parse(state.rollout),
						...state.userMessages.map((text) => ({
							role: 'user',
							text,
							tools: [],
							blocks: [{ kind: 'text', text }]
						})),
						{
							role: 'assistant',
							at: stamp,
							text: 'Fixture transcript',
							tools: [],
							blocks: [
								{ kind: 'text', text: 'Fixture transcript' },
								...state.extraBlocks,
								{
									kind: 'tool',
									name: 'bash',
									summary: 'inspect fixture',
									input: { command: 'echo fixture' },
									result: { text: 'fixture output', isError: false, truncatedLines: 0 },
									diffs: []
								}
							]
						},
						...(state.followingBlocks.length
							? [{ role: 'assistant', text: '', tools: [], blocks: state.followingBlocks }]
							: [])
					],
					subagents: state.children,
					queue: [],
					screenTail: 'fixture terminal',
					statusLines: [],
					statusAnsi: [],
					statusRows: [],
					degraded: state.degraded,
					degradedReason: null,
					hasMore: false,
					activity: null,
					menu: null,
					suggestion: '',
					secret: state.readSecret,
					picker: state.picker
						? {
								question: state.question,
								context: [],
								numbered: true,
								options: state.options.map((o) => ({ ...o, selected: o.index === state.selected })),
								multi: state.multi
							}
						: null
				},
				200,
				state.conditionalDetails ? { etag: '"fixture-detail"' } : {}
			);
		}
		return respond({});
	});
	await page.goto('/settings');
	await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
	return state;
}

async function move(page: Page, path: string) {
	await page.evaluate((path) => {
		const a = document.createElement('a');
		a.href = path;
		a.textContent = 'fixture navigation';
		a.id = 'fixture-link';
		document.body.append(a);
	}, path);
	await page.locator('#fixture-link').click();
	await page.locator('#fixture-link').evaluate((el) => el.remove());
	await expect.poll(() => new URL(page.url()).pathname).toBe(path);
}
async function openPane(page: Page, pane = 'a') {
	await move(page, `/a/${pane}`);
	await expect(page.getByRole('button', { name: 'Pane and tab controls' })).toBeVisible();
}
async function focusPage(page: Page) {
	await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
}

test('settings stay balanced on desktop and finger-sized on phones', async ({ page }) => {
	await fixture(page);
	const navBox = await page.getByRole('navigation', { name: 'Settings sections' }).boundingBox();
	const mainBox = await page.locator('main').boundingBox();
	expect(navBox).not.toBeNull();
	expect(mainBox).not.toBeNull();
	if (!navBox || !mainBox) return;
	const leftGap = mainBox.x - (navBox.x + navBox.width);
	const rightGap = 1400 - (mainBox.x + mainBox.width);
	expect(Math.abs(leftGap - rightGap)).toBeLessThan(16);

	await page.setViewportSize({ width: 320, height: 568 });
	await expect(page.locator('main details[data-section]')).toHaveCount(9);
	const header = page.locator('details[data-section="header"]');
	await expect
		.poll(async () => (await header.locator('summary').boundingBox())?.height ?? 0)
		.toBeGreaterThanOrEqual(44);
	await expect(header).toContainText('Model in the header');
	await expect(header).toContainText('Status lines');
	await expect(header).toContainText('Activity line');
	await expect(page.locator('details[data-section="appearance"]')).toContainText('Harness icons');
	const transcript = page.locator('details[data-section="transcript"]');
	await expect(transcript).not.toContainText('Model in the header');
	await expect(transcript).not.toContainText('Harness icons');
});

test('home list controls form one responsive summary card', async ({ page }) => {
	await fixture(page, { rollup: true, showGrouping: true, groupBy: 'workspace' });
	await move(page, '/');
	const filters = page.getByRole('group', { name: 'Filter the list' });
	const grouping = page.getByRole('group', { name: 'Group agents' });
	await expect(filters).toBeVisible();
	await expect(grouping).toBeVisible();
	await expect(filters.locator('..').getByText('Group', { exact: true })).toBeVisible();

	const working = filters.getByRole('button', { name: /^3 working/ });
	await working.click();
	await expect(working).toHaveAttribute('aria-pressed', 'true');
	const status = grouping.getByRole('button', { name: 'Status', exact: true });
	await status.click();
	await expect(status).toHaveAttribute('aria-pressed', 'true');

	await page.setViewportSize({ width: 320, height: 568 });
	await expect
		.poll(async () => (await filters.getByRole('button').first().boundingBox())?.height ?? 0)
		.toBeGreaterThanOrEqual(62);
	await expect
		.poll(async () => (await grouping.getByRole('button').first().boundingBox())?.height ?? 0)
		.toBeGreaterThanOrEqual(36);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

for (const paneView of ['conversation', 'terminal']) {
	test(`${paneView}: selecting a pane focuses its input`, async ({ page }) => {
		const state = await fixture(page, { paneView, tabStrip: 'always' });
		state.picker = false;
		await openPane(page);
		await page.locator('a[href="/a/c"][role="tab"]').click();
		await expect.poll(() => new URL(page.url()).pathname).toBe('/a/c');
		const input =
			paneView === 'terminal'
				? page.getByRole('textbox', { name: 'Send to this pane' })
				: page.locator('textarea').first();
		await expect(input).toBeFocused();
	});
}

test('desktop agent sessions focus the composer by click and keyboard', async ({ page }) => {
	const state = await fixture(page, { paneView: 'conversation', sidebarOpen: true });
	state.picker = false;
	await openPane(page);
	const agentList = page.locator('aside [data-agent-list]');
	const composer = page.locator('textarea').first();

	// Clicking the already-open session must still hand focus back from the sidebar.
	await agentList.locator('a[href="/a/a"]').click();
	await expect(composer).toBeFocused();

	// Links retain native keyboard activation; Enter takes the same focus-aware path.
	await agentList.locator('a[href="/a/b"]').focus();
	await page.keyboard.press('Enter');
	await expect.poll(() => new URL(page.url()).pathname).toBe('/a/b');
	await expect(page.locator('textarea').first()).toBeFocused();
});

for (const herdrLayout of [true, false]) {
	test(`sidebar with Herdr's layout ${herdrLayout ? 'on sections and nests' : 'off is one flat list'}`, async ({
		page
	}) => {
		// One agent started a helper, and a second agent is idle, so there are two statuses.
		const helper = { ...agents[0], paneId: 'k', title: 'Fixture helper' };
		const idle = { ...agents[1], status: 'idle' };
		const fleet = [agents[0], idle, agents[2], helper];
		const state = await fixture(page, { sidebarOpen: true, herdrLayout }, fleet);
		const [split, other] = workspaces[0].tabs;
		const helperPane = { ...split.panes[0], paneId: 'k', focused: false, parentPaneId: 'a' };
		state.treeData = [
			{
				...workspaces[0],
				tabs: [
					{ ...split, panes: [...split.panes, helperPane] },
					{ ...other, panes: [{ ...other.panes[0], status: 'idle' }] }
				]
			}
		];
		await move(page, '/');
		const sidebar = page.getByRole('navigation', { name: 'Session' });
		const list = sidebar.locator('[data-agent-list]');
		const helperRow = list.locator('a[href="/a/k"]');
		await expect(helperRow).toBeVisible();
		await expect(list.locator('a[href="/a/b"]')).toBeVisible();
		const headers = list.getByRole('button', { name: /^(working|idle)/ });
		const fold = list.getByRole('button', { name: 'Hide 1 started by this agent' });
		if (herdrLayout) {
			await expect(headers).toHaveCount(2);
			await expect(fold).toBeVisible();
			await expect(helperRow).toHaveAttribute('style', /padding-left/);
		} else {
			await expect(headers).toHaveCount(0);
			await expect(fold).toHaveCount(0);
			await expect(helperRow).not.toHaveAttribute('style', /padding-left/);
		}
	});
}

test('right-clicking a tab opens rename for that tab', async ({ page }) => {
	const state = await fixture(page, { tabStrip: 'always' });
	state.picker = false;
	await openPane(page);
	const tab = page.getByRole('tab', { name: /Split/ }).first();
	await tab.click({ button: 'right' });
	const menu = page.getByRole('menu', { name: 'tab options for Split' });
	await expect(menu).toBeVisible();
	await menu.getByRole('menuitem', { name: 'Rename tab' }).click();
	const dialog = page.getByRole('dialog', { name: 'tab controls' });
	const name = dialog.getByRole('textbox', { name: 'Name' });
	await expect(name).toBeFocused();
	await name.fill('Release');
	await dialog.getByRole('button', { name: 'Rename' }).click();
	await expect
		.poll(() => state.controlBodies.at(-1))
		.toEqual({
			action: 'rename',
			scope: 'tab',
			id: 't1',
			label: 'Release'
		});
});

test('right-clicking a sibling pane closes that pane without leaving the current one', async ({
	page
}) => {
	const state = await fixture(page, { tabStrip: 'always' });
	state.picker = false;
	await openPane(page);
	await page.locator('a[href="/a/c"][role="tab"]').click({ button: 'right' });
	const menu = page.getByRole('menu', { name: 'pane options for Fixture a' });
	await expect(menu).toBeVisible();
	await expect(menu.getByRole('menuitem')).toHaveText([
		'Rename pane',
		'Swap with focused pane',
		'Split right',
		'Split down',
		'Zoom',
		'Send right-clicks to pane',
		'Use Herdr right-click menu',
		'Close pane'
	]);
	await menu.getByRole('menuitem', { name: 'Close pane' }).click();
	const dialog = page.getByRole('dialog', { name: 'pane controls' });
	await expect(dialog.getByText('Close this pane?')).toBeVisible();
	await dialog.getByRole('button', { name: 'Close it' }).click();
	await expect
		.poll(() => state.controlBodies.at(-1))
		.toEqual({
			action: 'close',
			scope: 'pane',
			id: 'c',
			label: 'Fixture a'
		});
	await expect.poll(() => new URL(page.url()).pathname).toBe('/a/a');
});

test('the remaining pane menu actions dispatch to the pane that was right-clicked', async ({
	page
}) => {
	const state = await fixture(page, { tabStrip: 'always' });
	state.picker = false;
	await openPane(page);
	for (const [label, action] of [
		['Swap with focused pane', 'swap-focused'],
		['Split right', 'split-right'],
		['Split down', 'split-down'],
		['Zoom', 'zoom'],
		['Send right-clicks to pane', 'right-click-pane'],
		['Use Herdr right-click menu', 'right-click-herdr']
	] as const) {
		await page.locator('a[href="/a/c"][role="tab"]').click({ button: 'right' });
		await page.getByRole('menuitem', { name: label }).click();
		await expect.poll(() => state.controlBodies.at(-1)?.action).toBe(action);
		expect(state.controlBodies.at(-1)).toMatchObject({ scope: 'pane', id: 'c' });
	}
	await expect.poll(() => new URL(page.url()).pathname).toBe('/a/a');
});

test('an exited current pane moves to a surviving sibling instead of the 404 page', async ({
	page
}) => {
	const state = await fixture(page);
	state.picker = false;
	await openPane(page);
	state.treeData = workspaces.map((workspace) => ({
		...workspace,
		tabs: workspace.tabs.map((tab) => ({
			...tab,
			panes: tab.panes.filter((pane) => pane.paneId !== 'a')
		}))
	}));
	state.missingPanes.add('a');
	await expect.poll(() => new URL(page.url()).pathname, { timeout: 6000 }).toBe('/a/c');
	await expect(page.getByText('agent not found')).toHaveCount(0);
});

test('queued arrows precede fresh Enter selection; native summaries and resizers own their keys', async ({
	page
}) => {
	const state = await fixture(page);
	await openPane(page);
	await focusPage(page);
	let release!: () => void;
	state.keyDelay = new Promise((resolve) => (release = resolve));
	await page.keyboard.press('ArrowDown');
	await expect.poll(() => state.keys.length).toBe(1);
	await page.keyboard.press('Enter');
	await page.waitForTimeout(150);
	expect(state.answers).toEqual([]);
	release();
	await expect
		.poll(() => state.answers)
		.toEqual([{ index: 2, dialog: pickerIdentity(state), scope: '' }]);
	// A new dialog resets the held answer card.
	state.question = 'Next fixture';
	await move(page, '/a/b');
	const summary = page.locator('summary').first();
	await summary.focus();
	await page.keyboard.press('Enter');
	const handle = page.getByRole('button', { name: /Resize the sidebar/ });
	await handle.focus();
	await page.keyboard.press('ArrowRight');
	await page.waitForTimeout(150);
	expect(state.answers).toHaveLength(1);
	expect(state.keys).toHaveLength(1);
});

test('queued confirmations never cross pane navigation', async ({ page }) => {
	const state = await fixture(page);
	await openPane(page);
	await focusPage(page);
	let release!: () => void;
	state.keyDelay = new Promise((resolve) => (release = resolve));
	await page.keyboard.press('ArrowDown');
	await expect.poll(() => state.keys.length).toBe(1);
	await page.keyboard.press('Enter');
	await openPane(page, 'b');
	release();
	await page.waitForTimeout(250);
	expect(state.answers).toEqual([]);
});

test('write-ins beginning with digits remain text and refused sends merge newer drafts', async ({
	page
}) => {
	const state = await fixture(page);
	await openPane(page);
	await focusPage(page);
	await page.keyboard.press('3');
	const composer = page.locator('textarea').first();
	await expect(composer).toBeFocused();
	await page.keyboard.type('2 starts this answer');
	expect(state.answers).toEqual([]);
	let release!: () => void;
	state.answerDelay = new Promise((resolve) => (release = resolve));
	state.answerStatus = 409;
	await page.keyboard.press('Control+Enter');
	await expect.poll(() => state.answers.length).toBe(1);
	await composer.fill('newer draft');
	release();
	await expect(composer).toHaveValue(/2 starts this answer/);
	await expect(composer).toHaveValue(/newer draft/);
});

test('restored interrupted sends stay recoverable; Off retains all children in the bounded archive', async ({
	page
}) => {
	const state = await fixture(page, { subagentStrip: 'off' });
	state.picker = false;
	state.children.push(
		...Array.from({ length: 80 }, (_, i) => ({
			...state.children[0],
			id: `agent-${i}`,
			agentType: `Child ${i}`
		}))
	);
	await page.evaluate(() =>
		localStorage.setItem(
			'bordr-pending:a',
			JSON.stringify([{ id: 1, text: 'uncertain fixture send', at: Date.now(), state: 'sending' }])
		)
	);
	await openPane(page);
	await expect(page.getByRole('button', { name: 'Finished fixture done 3' })).toHaveCount(0);
	await page.getByRole('button', { name: 'Pane and tab controls' }).click();
	await expect(page.getByText('Finished fixture', { exact: true })).toBeVisible();
	const dialog = page.getByRole('dialog', { name: /controls/ });
	expect(await dialog.evaluate((el) => getComputedStyle(el).overflowY)).toBe('auto');
	expect(await dialog.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
	await page.getByText('Child 79', { exact: true }).scrollIntoViewIfNeeded();
	await expect(page.getByText('Child 79', { exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(page.getByText(/Delivery unconfirmed/)).toBeVisible();
	await page.getByRole('button', { name: 'Restore draft', exact: true }).click();
	await expect(page.locator('textarea').first()).toHaveValue('uncertain fixture send');
});

for (const [screen, viewport] of Object.entries({
	phone: { width: 390, height: 844 },
	desktop: { width: 1400, height: 900 }
})) {
	for (const repeated of [false, true]) {
		test(`timestamp-free ${repeated ? 'repeated' : 'new'} prompts retire their pending copy on ${screen}`, async ({
			page
		}) => {
			await page.setViewportSize(viewport);
			const state = await fixture(page);
			state.picker = false;
			const text = 'Please inspect the fixture output.';
			if (repeated) state.userMessages.push(text);
			await openPane(page);
			const composer = page.locator('textarea').first();
			await composer.fill(text);
			await composer.press('Control+Enter');
			await expect.poll(() => state.promptCalls.length).toBe(1);
			const copies = page.locator('.transcript-rows').getByText(text, { exact: true });
			await expect(copies).toHaveCount(repeated ? 2 : 1);
			await expect
				.poll(async () =>
					page.evaluate(() => JSON.parse(localStorage.getItem('bordr-pending:a') ?? '[]')[0]?.state)
				)
				.toBe('queued');

			state.userMessages.push(text);
			await openPane(page, 'b');
			await openPane(page, 'a');
			await expect(copies).toHaveCount(repeated ? 2 : 1);
			await expect
				.poll(async () =>
					page.evaluate(() => JSON.parse(localStorage.getItem('bordr-pending:a') ?? '[]').length)
				)
				.toBe(0);
		});
	}
}

test('a send herdr has not confirmed stays as unconfirmed and is not handed back to send twice', async ({
	page
}) => {
	const state = await fixture(page);
	state.picker = false;
	state.promptStatus = 504;
	await openPane(page);
	const composer = page.locator('textarea').first();
	await composer.fill('slow fixture send');
	await composer.press('Control+Enter');
	await expect.poll(() => state.promptCalls.length).toBe(1);
	await expect(page.getByText(/Delivery unconfirmed/)).toBeVisible();
	await expect(composer).toHaveValue('');
	expect(
		await page.evaluate(() => JSON.parse(localStorage.getItem('bordr-pending:a') ?? '[]')[0]?.state)
	).toBe('unconfirmed');
});

test('unreturned workflow children never imply liveness or successful completion', async ({
	page
}) => {
	const state = await fixture(page);
	state.children = [
		{
			...state.children[0],
			done: false,
			workflow: { runId: 'wf_fixture', name: 'Fixture workflow', termination: 'killed' }
		} as (typeof state.children)[number]
	];
	await openPane(page);
	await expect(page.getByText('run killed · results missing', { exact: true })).toBeVisible();
	await expect(page.getByText('no result recorded', { exact: true })).toBeVisible();
});

test('All includes finished-only children and desktop Files/Search menus have visible drawers', async ({
	page
}) => {
	const state = await fixture(page);
	state.picker = false;
	await openPane(page);
	await expect(page.getByText('Finished fixture', { exact: true })).toBeVisible();
	for (const path of ['/f', '/search']) {
		await move(page, path);
		await page
			.getByRole('button', { name: /Session list|Workspaces/, exact: true })
			.first()
			.click();
		await expect(page.getByRole('button', { name: 'Close the session list' })).toBeVisible();
		await page.getByRole('button', { name: 'Close the session list' }).click();
	}
});

for (const width of [390, 1400]) {
	test.describe(`recalled state at ${width}px`, () => {
		test.use({ viewport: { width, height: 844 } });
		test('cached questions are inert until a live snapshot and answers carry its identity', async ({
			page
		}) => {
			const state = await fixture(page, {}, agents, 60_000);
			const live = {
				...agents[0],
				status: 'blocked',
				picker: {
					question: 'New fixture question',
					context: [],
					multi: false,
					options: [
						{ index: 1, label: 'Live answer', selected: true },
						{ index: 2, label: 'Decline', selected: false }
					]
				}
			};
			await page.addInitScript(
				(cached) =>
					localStorage.setItem(
						'bordr:last:agents',
						JSON.stringify({ at: Date.now(), value: [cached] })
					),
				{
					...live,
					picker: {
						...live.picker,
						question: 'Old question',
						options: [{ index: 1, label: 'Stale answer', selected: true }]
					}
				}
			);
			await page.goto('/');
			await expect(page.locator('a[href="/a/a"]').first()).toBeVisible();
			await expect(page.getByRole('button', { name: /Stale answer/ })).toHaveCount(0);
			await page.evaluate(
				(value) => window.dispatchEvent(new CustomEvent('fixture-agents', { detail: [value] })),
				live
			);
			await page.getByRole('button', { name: /Live answer/ }).click();
			await expect.poll(() => state.answers.length).toBe(1);
			expect(state.answers[0].dialog).toContain('New fixture question');
		});

		test('cached remote workspaces restore navigation without claiming live reachability', async ({
			page
		}, testInfo) => {
			await fixture(page);
			await page.route('**/api/dirs', (route) =>
				route.fulfill({ json: { path: '/fixture', display: '/fixture', parent: null, dirs: [] } })
			);
			await page.addInitScript(() => {
				localStorage.setItem(
					'bordr:last:panes',
					JSON.stringify({
						at: Date.now(),
						value: {
							workspaces: [
								{
									workspaceId: 'laptop~w1',
									machine: 'laptop',
									label: 'Cached remote project',
									branch: '',
									number: 1,
									ahead: 0,
									behind: 0,
									focused: false,
									tabs: [
										{
											tabId: 'laptop~w1:t1',
											workspaceId: 'laptop~w1',
											label: '1',
											number: 1,
											focused: false,
											panes: [
												{
													paneId: 'laptop~w1:p1',
													tabId: 'laptop~w1:t1',
													workspaceId: 'laptop~w1',
													agent: '',
													status: 'idle',
													title: 'Shell',
													cwd: '/fixture',
													hasAgent: false,
													focused: false
												}
											]
										}
									]
								}
							]
						}
					})
				);
			});
			let release!: () => void;
			const pending = new Promise<void>((resolve) => {
				release = resolve;
			});
			await page.route('**/api/panes', async (route) => {
				await pending;
				await route.fulfill({ json: { workspaces: [], machines: [] } });
			});
			try {
				await page.goto('/');
				if (width === 390)
					await page.getByRole('button', { name: 'Workspaces', exact: true }).click();
				const sidebar = page.getByRole('navigation', { name: 'Session' });
				const cached = sidebar.getByRole('link', { name: /Cached remote project/ });
				await expect(cached).toBeVisible();
				await expect(sidebar.getByRole('button', { name: /laptop.*last seen/ })).toBeVisible();
				await expect(cached).toHaveAttribute('href', /laptop.*w1.*p1/);
				expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
					true
				);
				await page.screenshot({
					path: testInfo.outputPath('cached-remote.png'),
					animations: 'disabled'
				});
				release();
				await expect(cached).toHaveCount(0);
				await sidebar.getByRole('button', { name: 'new', exact: true }).click();
				const hint = page.getByPlaceholder('Defaults to the folder name');
				await expect(hint).toBeVisible();
				await hint.scrollIntoViewIfNeeded();
				await page.screenshot({
					path: testInfo.outputPath('new-agent.png'),
					animations: 'disabled'
				});
			} finally {
				release();
			}
		});

		test('malformed nested caches cannot break a later live list', async ({ page }) => {
			await fixture(page);
			await page.addInitScript(() => {
				for (const [key, value] of Object.entries({ agents: [null], panes: { workspaces: [{}] } }))
					localStorage.setItem(`bordr:last:${key}`, JSON.stringify({ at: Date.now(), value }));
			});
			await page.goto('/');
			await expect(page.locator('a[href="/a/a"]').first()).toBeVisible();
			expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
				true
			);
		});
	});
}

test('a retargeted pane with a lower sequence is acknowledged again', async ({ page }) => {
	const state = await fixture(page);
	state.detailSeq = 9;
	await openPane(page);
	await expect.poll(() => state.reads.some((r) => r.seq === 9)).toBe(true);
	state.detailSeq = 2;
	await expect.poll(() => state.reads.some((r) => r.seq === 2), { timeout: 10_000 }).toBe(true);
});

test('a refused read marker is retried on the next detail refresh', async ({ page }) => {
	const state = await fixture(page);
	state.readStatus = 503;
	state.conditionalDetails = true;
	await openPane(page);
	await expect.poll(() => state.reads.length).toBeGreaterThan(0);
	state.readStatus = 200;
	await expect.poll(() => state.detail304s, { timeout: 10_000 }).toBeGreaterThan(0);
	await expect.poll(() => state.reads.length, { timeout: 10_000 }).toBeGreaterThan(1);
});

test.describe('mobile', () => {
	test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
	for (const paneView of ['conversation', 'terminal']) {
		test(`${paneView}: hidden strips retain the full ring including shells`, async ({ page }) => {
			const state = await fixture(page, { paneView, tabStrip: 'off' });
			state.picker = false;
			await openPane(page);
			await expect.poll(() => state.trees).toBeGreaterThan(0);
			await page.evaluate(() => new Promise(requestAnimationFrame));
			const cdp = await page.context().newCDPSession(page);
			for (const pane of ['c', 'shell', 'b', 'a']) {
				await cdp.send('Input.dispatchTouchEvent', {
					type: 'touchStart',
					touchPoints: [{ x: 90, y: 350 }]
				});
				await cdp.send('Input.dispatchTouchEvent', {
					type: 'touchMove',
					touchPoints: [{ x: 310, y: 352 }]
				});
				await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
				await expect.poll(() => new URL(page.url()).pathname).toBe(`/a/${pane}`);
				await expect(page.getByRole('button', { name: 'Pane and tab controls' })).toBeVisible();
			}
		});
	}
	test('touch drawer corner closes instead of navigating Home', async ({ page }) => {
		const state = await fixture(page);
		state.picker = false;
		await openPane(page);
		const menu = page.getByRole('button', { name: 'Session list', exact: true });
		const box = (await menu.boundingBox())!;
		await menu.tap();
		const x = box.x + box.width / 2,
			y = box.y + box.height / 2;
		expect(
			await page.evaluate(
				([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label'),
				[x, y]
			)
		).toBe('Close the session list');
		await page.touchscreen.tap(x, y);
		await expect(page.getByRole('button', { name: 'Close the session list' })).toBeHidden();
		expect(new URL(page.url()).pathname).toBe('/a/a');
	});
});

test('duplicate todo prose renders and numbered long diffs keep gutters aligned', async ({
	page
}) => {
	const state = await fixture(page);
	state.picker = false;
	const long = 'x'.repeat(300);
	state.extraBlocks = [
		{
			kind: 'tool',
			name: 'todo',
			summary: 'fixture plan',
			input: {},
			result: null,
			diffs: [],
			todo: {
				completed: 0,
				abandoned: 0,
				closed: 0,
				total: 4,
				open: 4,
				blocked: 0,
				activePhase: 'Repeated phase',
				activePhaseIndex: 1,
				phaseCount: 2,
				phases: [1, 2].map(() => ({
					name: 'Repeated phase',
					items: [1, 2].map(() => ({ content: 'Repeated task', status: 'pending' }))
				}))
			}
		},
		{
			kind: 'tool',
			name: 'edit',
			summary: '/fixture.ts',
			input: {},
			result: { text: 'edited', isError: false, truncatedLines: 0 },
			diffs: [
				{
					file: '/fixture.ts',
					before: Array.from({ length: 80 }, (_, i) => `${i} ${long}`).join('\n'),
					after: Array.from({ length: 80 }, (_, i) => `${i} changed ${long}`).join('\n'),
					beforeLines: Array.from({ length: 80 }, (_, i) => 5 + i * 2),
					afterLines: Array.from({ length: 80 }, (_, i) => 5 + i * 2)
				}
			]
		}
	];
	await openPane(page);
	const plan = page.locator('summary').filter({ hasText: 'plan' }).first();
	await plan.click();
	await expect(page.getByText('Repeated task', { exact: true })).toHaveCount(4);
	// The plan and the edit are consecutive calls, so they sit in one fold.
	await page.locator('.transcript-rows details.group > summary').click();
	const edit = page.locator('summary').filter({ hasText: 'fixture.ts' }).first();
	await edit.click();
	const numbered = page.locator('.numbered').first();
	await expect(numbered).toBeVisible();
	expect(await numbered.evaluate((el) => getComputedStyle(el).flexShrink)).toBe('0');
	const tails = page.locator('.transcript-rows > * svg[viewBox="0 0 14 18"]');
	expect(await tails.count()).toBeGreaterThan(0);
	for (let i = 0; i < (await tails.count()); i++) {
		expect(
			await tails.nth(i).evaluate((el) => {
				const row = el.closest('.transcript-rows > *')!.getBoundingClientRect();
				const tail = el.getBoundingClientRect();
				return tail.left >= row.left - 1 && tail.right <= row.right + 1;
			})
		).toBe(true);
	}
});

test('a write-in failure after navigation restores the originating pane only', async ({ page }) => {
	const state = await fixture(page);
	await openPane(page);
	await focusPage(page);
	await page.keyboard.press('3');
	const composer = page.locator('textarea').first();
	await composer.fill('original answer');
	let release!: () => void;
	state.answerDelay = new Promise((resolve) => (release = resolve));
	state.answerStatus = 409;
	await page.getByRole('button', { name: 'Send', exact: true }).click();
	await expect.poll(() => state.answers.length).toBe(1);
	await openPane(page, 'b');
	await composer.fill('other pane draft');
	release();
	await expect(composer).toHaveValue('other pane draft');
	await expect
		.poll(() => page.evaluate(() => localStorage.getItem('bordr-draft:a')))
		.toContain('original answer');
	await openPane(page, 'a');
	await expect(composer).toHaveValue('original answer');
});

test('closing a hidden split tab captures membership before asynchronous tree changes', async ({
	page
}) => {
	const state = await fixture(page);
	state.picker = false;
	await openPane(page, 'c');
	await expect.poll(() => state.trees).toBeGreaterThan(0);
	await page.getByRole('button', { name: 'Pane and tab controls' }).click();
	await page.getByRole('button', { name: 'tab', exact: true }).click();
	let release!: () => void;
	state.controlDelay = new Promise((resolve) => (release = resolve));
	await page
		.getByRole('button', { name: 'Close this tab ends what is running', exact: true })
		.click();
	await page.getByRole('button', { name: 'Close it', exact: true }).click();
	await expect.poll(() => state.controlCalls).toBe(1);
	const reads = state.trees;
	state.treeData = [];
	await expect.poll(() => state.trees, { timeout: 8000 }).toBeGreaterThan(reads);
	await page.evaluate(() => new Promise(requestAnimationFrame));
	release();
	await expect.poll(() => new URL(page.url()).pathname).toBe('/a/b');
});

test('terminal serializes empty Enter behind typing and cancels old-pane continuations', async ({
	page
}) => {
	const state = await fixture(page, { paneView: 'terminal' });
	state.picker = false;
	await openPane(page);
	const input = page.getByRole('textbox', { name: 'Send to this pane' });
	let release!: () => void;
	state.typeDelay = new Promise((r) => {
		release = r;
	});
	await input.fill('first terminal text');
	await input.press('Enter');
	await input.press('Enter');
	await expect.poll(() => state.typeCalls.length).toBe(1);
	await page.waitForTimeout(100);
	expect(state.keys).toEqual([]);
	release();
	await expect.poll(() => state.keys.length).toBe(2);
	expect(state.keyPanes).toEqual(['a', 'a']);
	state.typeDelay = new Promise((r) => {
		release = r;
	});
	await input.fill('old pane text');
	await input.press('Enter');
	await input.fill('queued old draft');
	await input.press('Tab');
	await expect.poll(() => state.typeCalls.length).toBe(2);
	await openPane(page, 'b');
	await input.fill('new pane text');
	release();
	await page.waitForTimeout(200);
	expect(state.typeCalls).toHaveLength(2);
	expect(state.keys).toHaveLength(2);
	await expect(input).toHaveValue('new pane text');
	await expect
		.poll(() => page.evaluate(() => localStorage.getItem('bordr-draft:a')))
		.toContain('queued old draft');
});

test('terminal password prompt masks the input and never saves it to the draft', async ({
	page
}) => {
	const state = await fixture(page, { paneView: 'terminal' });
	state.picker = false;
	state.readSecret = true;
	await openPane(page);
	// A password field is what makes a phone keyboard stop suggesting and learning.
	const secret = page.getByLabel('Password for this pane');
	await expect(secret).toHaveAttribute('type', 'password');
	await secret.fill('hunter2');
	await page.waitForTimeout(700); // past the draft store's save delay
	expect(await page.evaluate(() => localStorage.getItem('bordr-draft:a') ?? '')).not.toContain(
		'hunter2'
	);
	await secret.press('Enter');
	await expect.poll(() => state.typeCalls.map((c) => c.text)).toContain('hunter2');
	await expect(secret).toHaveValue('');

	// A refused password is dropped, not put back where the draft is saved.
	state.typeStatus = 409;
	await secret.fill('wrong-one');
	await secret.press('Enter');
	await expect.poll(() => state.typeCalls.length).toBe(2);
	await page.waitForTimeout(700);
	await expect(secret).toHaveValue('');
	expect(await page.evaluate(() => localStorage.getItem('bordr-draft:a') ?? '')).not.toContain(
		'wrong-one'
	);

	// Prompt gone: back to a normal field.
	state.readSecret = false;
	await expect(page.getByRole('textbox', { name: 'Send to this pane' })).toHaveAttribute(
		'type',
		'text'
	);
});

test('terminal lock button hides the input by hand', async ({ page }) => {
	const state = await fixture(page, { paneView: 'terminal' });
	state.picker = false;
	await openPane(page);
	const input = page.getByRole('textbox', { name: 'Send to this pane' });
	await input.fill('kept draft');
	await page.getByRole('button', { name: 'Hide input' }).click();
	const secret = page.getByLabel('Password for this pane');
	await expect(secret).toHaveAttribute('type', 'password');
	await expect(secret).toHaveValue('');
	await page.getByRole('button', { name: 'Hide input' }).click();
	await expect(input).toHaveValue('kept draft');
});

test('composer password prompt types the secret as keys and never saves or echoes it', async ({
	page
}) => {
	const state = await fixture(page);
	state.picker = false;
	state.readSecret = true;
	await openPane(page);
	const secret = page.getByLabel('Password for this pane');
	await expect(secret).toHaveAttribute('type', 'password');
	await secret.fill('hunter2');
	await page.waitForTimeout(700); // past the draft store's save delay
	expect(await page.evaluate(() => localStorage.getItem('bordr-draft:a') ?? '')).not.toContain(
		'hunter2'
	);
	await secret.press('Enter');
	await expect.poll(() => state.typeCalls.map((c) => c.text)).toContain('hunter2');
	await expect.poll(() => state.keys).toContainEqual(['enter']);
	expect(state.promptCalls).toEqual([]);
	await expect(secret).toHaveValue('');
	await expect(page.getByText('hunter2')).toHaveCount(0);
});

test('composer lock button masks it by hand and gives the draft back', async ({ page }) => {
	const state = await fixture(page);
	state.picker = false;
	await openPane(page);
	const box = page.getByRole('textbox', { name: 'Message' });
	await box.fill('kept draft');
	await page.getByRole('button', { name: 'Hide input' }).click();
	const secret = page.getByLabel('Password for this pane');
	await expect(secret).toHaveAttribute('type', 'password');
	await expect(secret).toHaveValue('');
	await page.getByRole('button', { name: 'Show input' }).click();
	await expect(box).toHaveValue('kept draft');
	// Five buttons in the row still leave room to type on the narrowest phone.
	await page.setViewportSize({ width: 320, height: 640 });
	expect((await box.boundingBox())!.width).toBeGreaterThanOrEqual(80);
});

test('terminal failed flush restores the original draft and never sends its key', async ({
	page
}) => {
	const state = await fixture(page, { paneView: 'terminal' });
	state.picker = false;
	await openPane(page);
	const input = page.getByRole('textbox', { name: 'Send to this pane' });
	let release!: () => void;
	state.typeDelay = new Promise((r) => {
		release = r;
	});
	state.typeStatus = 409;
	await input.fill('refused terminal');
	await input.press('Tab');
	await expect.poll(() => state.typeCalls.length).toBe(1);
	await openPane(page, 'b');
	await input.fill('new draft');
	release();
	await expect
		.poll(() => page.evaluate(() => localStorage.getItem('bordr-draft:a')))
		.toContain('refused terminal');
	await expect(input).toHaveValue('new draft');
	expect(state.keys).toEqual([]);
});

test('terminal write-in focuses its input and submits the selected row via answer', async ({
	page
}) => {
	const state = await fixture(page, { paneView: 'terminal' });
	await openPane(page);
	await page.getByRole('button', { name: /Other/ }).click();
	const input = page.getByRole('textbox', { name: 'Send to this pane' });
	await expect(input).toBeFocused();
	await input.fill('terminal write-in');
	await input.press('Enter');
	await expect
		.poll(() => state.answers)
		.toEqual([{ index: 3, text: 'terminal write-in', dialog: pickerIdentity(state), scope: '' }]);
	expect(state.typeCalls).toEqual([]);
	expect(state.keys).toEqual([]);
});

test('successful type into a question preserves newer unsent composer text', async ({ page }) => {
	const state = await fixture(page);
	await openPane(page);
	const input = page.locator('textarea').first();
	let release!: () => void;
	state.typeDelay = new Promise((r) => {
		release = r;
	});
	await input.fill('sent into question');
	await input.press('Control+Enter');
	await expect.poll(() => state.typeCalls.length).toBe(1);
	await input.fill('NEWER UNSENT TEXT');
	release();
	await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
	await expect(input).toHaveValue('NEWER UNSENT TEXT');
	await expect
		.poll(() => page.evaluate(() => localStorage.getItem('bordr-draft:a')))
		.toBe('NEWER UNSENT TEXT');
});

for (const kind of ['prompt', 'command', 'image', 'answer']) {
	test(`acknowledged off-screen ${kind} persists its outcome on the originating pane`, async ({
		page
	}) => {
		const state = await fixture(page);
		state.picker = kind === 'answer';
		if (kind === 'command') state.command = { name: 'reload', message: 'Fixture reload confirmed' };
		await openPane(page);
		let release!: () => void;
		const held = new Promise<void>((r) => {
			release = r;
		});
		if (kind === 'answer') {
			state.answerDelay = held;
			await page.getByRole('button', { name: /1 One/ }).click();
		} else {
			state.promptDelay = held;
			if (kind === 'image')
				await page.locator('input[type=file]').setInputFiles({
					name: 'fixture.txt',
					mimeType: 'text/plain',
					buffer: Buffer.from('fixture')
				});
			await page
				.locator('textarea')
				.first()
				.fill(kind === 'command' ? '/reload' : 'off-screen fixture send');
			await page.locator('textarea').first().press('Control+Enter');
		}
		await expect
			.poll(() => (kind === 'answer' ? state.answers.length : state.promptCalls.length))
			.toBe(1);
		await openPane(page, 'b');
		release();
		const stored = () =>
			page.evaluate(() => JSON.parse(localStorage.getItem('bordr-pending:a') ?? '[]'));
		await expect
			.poll(async () => (await stored())[0]?.state)
			.toBe(kind === 'command' ? 'accepted' : 'queued');
		if (kind === 'command') expect((await stored())[0].receipt).toBe('Fixture reload confirmed');
		await openPane(page, 'a');
		expect((await stored())[0].state).not.toBe('unconfirmed');
	});
}

test('multi-select Submit uses the verified submit operation, not the checkbox toggle key', async ({
	page
}) => {
	const state = await fixture(page);
	state.multi = true;
	await openPane(page);
	await page.getByRole('button', { name: 'Submit selection', exact: true }).click();
	await expect
		.poll(() => state.answers)
		.toEqual([{ submit: true, dialog: pickerIdentity(state), scope: '' }]);
	expect(state.keys).toEqual([]);
});

/**
 * The lapse that takes back an unconfirmed tick must not run out while that
 * tick's own send is going out. A tap queued behind a slow send used to keep
 * the timer from its tap, so it lapsed partway through its own send.
 */
test('a queued checkbox tap keeps its tick while its own send is going out', async ({ page }) => {
	const state = await fixture(page);
	const boxes = [
		{ index: 1, label: 'One', checked: false },
		{ index: 2, label: 'Two', checked: false }
	];
	state.options = boxes;
	state.multi = true;
	await page.clock.install();
	await openPane(page);
	const box = (label: string) => page.locator('.zm-answers button', { hasText: label });
	let releaseFirst!: () => void;
	state.answerDelay = new Promise((resolve) => (releaseFirst = resolve));
	await box('One').click();
	await expect.poll(() => state.answers.length).toBe(1);
	await box('Two').click();
	await expect(box('Two')).toContainText('✓');

	// The first send settles after 4 s, and the queued tap goes out behind it.
	await page.clock.runFor(4_000);
	let releaseSecond!: () => void;
	state.answerDelay = new Promise((resolve) => (releaseSecond = resolve));
	releaseFirst();
	await expect.poll(() => state.answers.map((a) => a.index)).toEqual([1, 2]);

	// 7 s after the tap, 3 s into its own send: still shown as ticked.
	await page.clock.runFor(3_000);
	await expect(box('Two')).toContainText('✓');
	releaseSecond();
});

test('a stale conversation width cap cannot waste desktop space', async ({ page }) => {
	const state = await fixture(page, { conversationWidth: 'comfortable' });
	state.picker = false;
	state.treeData = [
		{
			...workspaces[0],
			tabs: [{ ...workspaces[0].tabs[0], panes: [workspaces[0].tabs[0].panes[0]] }]
		}
	];
	await openPane(page);
	const main = page.locator('.transcript-rows').locator('xpath=ancestor::main[1]');
	for (const viewport of [1400, 1600]) {
		await page.setViewportSize({ width: viewport, height: 900 });
		await expect
			.poll(async () => main.evaluate((el) => el.getBoundingClientRect().width))
			.toBeGreaterThan(0);
		const sizes = await main.evaluate((el) => ({
			main: el.getBoundingClientRect().width,
			available: el.parentElement!.getBoundingClientRect().width
		}));
		expect(Math.abs(sizes.main - sizes.available)).toBeLessThan(2);
	}
});

test('terminal failure cancels empty confirmations queued behind the failed text', async ({
	page
}) => {
	const state = await fixture(page, { paneView: 'terminal' });
	state.picker = false;
	await openPane(page);
	const input = page.getByRole('textbox', { name: 'Send to this pane' });
	let release!: () => void;
	state.typeDelay = new Promise((r) => {
		release = r;
	});
	state.typeStatus = 409;
	await input.fill('refused text');
	await input.press('Enter');
	await input.fill('second unsent');
	await input.press('Enter');
	await input.press('Enter');
	await expect.poll(() => state.typeCalls.length).toBe(1);
	release();
	await expect
		.poll(() => page.evaluate(() => localStorage.getItem('bordr-draft:a')))
		.toBe('refused text\nsecond unsent');
	await page.waitForTimeout(100);
	expect(state.keys).toEqual([]);
	state.typeDelay = null;
	state.typeStatus = 200;
	await input.fill('reviewed retry');
	await input.press('Enter');
	await expect.poll(() => state.keys.length).toBe(1);
});

test('the installed app’s New agent shortcut opens the sheet once and leaves the page usable', async ({
	page
}) => {
	await fixture(page);
	await page.route('**/api/agents/new', (route) =>
		route.fulfill({ json: { machines: [{ id: 'atlas', label: 'atlas' }] } })
	);
	await page.goto('/?new=1');
	const machine = page.getByRole('combobox', { name: 'machine' });
	await machine.selectOption('atlas');
	await page.getByRole('button', { name: 'claude', exact: true }).click();
	await expect(page.getByRole('button', { name: /^Start claude in ~/ })).toBeEnabled();
	expect(new URL(page.url()).search).toBe('');
	await page.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(machine).toBeHidden();
	// A refresh of the list must not open it again.
	await page.evaluate(
		(agents) => window.dispatchEvent(new CustomEvent('fixture-agents', { detail: agents })),
		agents.map((agent) => ({ ...agent, seq: 2 }))
	);
	await page.waitForTimeout(250);
	await expect(machine).toBeHidden();
});

test('Home does not hide a same-word approval for a new subject during the receipt hold', async ({
	page
}) => {
	const picker = {
		question: 'Proceed?',
		context: ['tool A'],
		multi: false,
		options: [
			{ index: 1, label: 'Yes', selected: true },
			{ index: 2, label: 'No', selected: false }
		]
	};
	const fleet = [{ ...agents[0], status: 'blocked', picker }];
	await fixture(page, {}, fleet);
	await move(page, '/');
	await page.getByRole('button', { name: '1. Yes', exact: true }).click();
	await expect(page.getByText('sent “Yes”', { exact: true })).toBeVisible();
	await page.evaluate(
		(agents) => window.dispatchEvent(new CustomEvent('fixture-agents', { detail: agents })),
		[{ ...fleet[0], seq: 2, picker: { ...picker, context: ['tool B'] } }]
	);
	await expect(page.getByRole('button', { name: '1. Yes', exact: true })).toBeVisible();
});

test('Home does not hold an identical question after its source changes', async ({ page }) => {
	const picker = {
		question: 'Proceed?',
		multi: false,
		options: [{ index: 1, label: 'Yes', selected: true }]
	};
	const fleet = [{ ...agents[0], status: 'blocked', readScope: 'source-a', picker }];
	await fixture(page, {}, fleet);
	await move(page, '/');
	await page.getByRole('button', { name: '1. Yes', exact: true }).click();
	await expect(page.getByText('sent “Yes”', { exact: true })).toBeVisible();
	await page.evaluate(
		(agents) => window.dispatchEvent(new CustomEvent('fixture-agents', { detail: agents })),
		[{ ...fleet[0], readScope: 'source-b' }]
	);
	await expect(page.getByRole('button', { name: '1. Yes', exact: true })).toBeVisible();
});

for (const view of ['conversation', 'terminal']) {
	test(`${view}: a retargeted write-in stays recoverable and cannot become raw typing`, async ({
		page
	}) => {
		const state = await fixture(page, { paneView: view });
		state.readScope = 'source-a';
		await openPane(page);
		await page.getByRole('button', { name: /3 Other/ }).click();
		const input =
			view === 'terminal'
				? page.getByRole('textbox', { name: 'Send to this pane' })
				: page.locator('textarea').first();
		await input.fill('draft for source A');
		state.readScope = 'source-b';
		await expect.poll(() => state.reads.some((read) => read.scope === 'source-b')).toBe(true);
		await expect(page.getByRole('button', { name: /3 Other/ })).not.toHaveAttribute(
			'aria-pressed',
			'true'
		);
		await input.press(view === 'terminal' ? 'Enter' : 'Control+Enter');
		await expect(input).toHaveValue('draft for source A');
		expect(state.answers).toEqual([]);
		expect(state.typeCalls).toEqual([]);
		await page.getByRole('button', { name: /3 Other/ }).click();
		await input.press(view === 'terminal' ? 'Enter' : 'Control+Enter');
		await expect
			.poll(() => state.answers)
			.toEqual([
				{ index: 3, text: 'draft for source A', dialog: pickerIdentity(state), scope: 'source-b' }
			]);
	});
}

test('queued picker confirmation cannot follow an identical question to a replacement source', async ({
	page
}) => {
	const state = await fixture(page);
	state.readScope = 'source-a';
	await openPane(page);
	await focusPage(page);
	let release!: () => void;
	state.keyDelay = new Promise((resolve) => (release = resolve));
	await page.keyboard.press('ArrowDown');
	await expect.poll(() => state.keys.length).toBe(1);
	await page.keyboard.press('Enter');
	state.readScope = 'source-b';
	await expect.poll(() => state.reads.some((read) => read.scope === 'source-b')).toBe(true);
	release();
	await expect.poll(() => state.operations.includes('keys:end')).toBe(true);
	await page.waitForTimeout(250);
	expect(state.answers).toEqual([]);
});

test.describe('machine filter', () => {
	test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
	test('narrows the list to one machine, keeps blocked agents, and says so', async ({ page }) => {
		const remote = (paneId: string, status: string) => ({
			...agents[0],
			paneId: `laptop~${paneId}`,
			title: `Remote ${paneId}`,
			status,
			machine: 'laptop'
		});
		await fixture(page, {}, [agents[0], remote('b', 'working'), remote('c', 'blocked')]);
		await page.goto('/');
		const main = page.locator('main');
		const row = (pane: string) => main.locator(`a[href="/a/${pane}"]`).first();
		await expect(row('laptop~b')).toBeVisible();

		const machines = page.getByRole('group', { name: 'Show one machine' });
		await expect(machines.getByRole('button')).toHaveText([
			'All',
			/This computer\s*1/,
			/laptop\s*2/
		]);

		await machines.getByRole('button', { name: /This computer/ }).click();
		await expect(row('a')).toBeVisible();
		await expect(main.locator('a[href="/a/laptop~b"]')).toHaveCount(0);
		// A filter never hides a question, whichever machine asks it.
		await expect(main.getByText('Remote c').first()).toBeVisible();
		await expect(main.getByText('Filtered to this computer · 1 hidden')).toBeVisible();

		await main.getByRole('button', { name: 'Show all' }).click();
		await expect(row('laptop~b')).toBeVisible();
		await expect(machines.getByRole('button', { name: 'All' })).toHaveAttribute(
			'aria-pressed',
			'true'
		);
	});

	test('shows no machine row while every agent is on this computer', async ({ page }) => {
		await fixture(page);
		await page.goto('/');
		await expect(page.locator('main a[href="/a/a"]').first()).toBeVisible();
		await expect(page.getByRole('group', { name: 'Show one machine' })).toHaveCount(0);
	});
});

test.describe('filtered mobile navigation', () => {
	test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
	test('swipes include shells but exclude idle agents outside the working list', async ({
		page
	}) => {
		const state = await fixture(
			page,
			{ listFilter: 'working' },
			agents.map((a) => ({ ...a, status: a.paneId === 'b' ? 'idle' : 'working' }))
		);
		state.picker = false;
		await openPane(page);
		await expect.poll(() => state.trees).toBeGreaterThan(0);
		const cdp = await page.context().newCDPSession(page);
		for (const pane of ['c', 'shell', 'a']) {
			await cdp.send('Input.dispatchTouchEvent', {
				type: 'touchStart',
				touchPoints: [{ x: 90, y: 350 }]
			});
			await cdp.send('Input.dispatchTouchEvent', {
				type: 'touchMove',
				touchPoints: [{ x: 310, y: 350 }]
			});
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
			await expect.poll(() => new URL(page.url()).pathname).toBe(`/a/${pane}`);
			await page.waitForTimeout(350);
		}
	});
});

test('terminal write-in shares the full type/Tab queue and captures its row, dialog and text', async ({
	page
}) => {
	const state = await fixture(page, { paneView: 'terminal' });
	state.options.push({ index: 4, label: 'Another write-in', writeIn: true });
	await openPane(page);
	const input = page.getByRole('textbox', { name: 'Send to this pane' });
	let typed!: () => void;
	let keyed!: () => void;
	state.typeDelay = new Promise((r) => {
		typed = r;
	});
	state.keyDelay = new Promise((r) => {
		keyed = r;
	});
	await input.fill('earlier terminal text');
	await input.press('Tab');
	await expect.poll(() => state.typeCalls.length).toBe(1);
	await page.getByRole('button', { name: /3 Other/ }).click();
	await input.fill('captured write-in');
	await input.press('Enter');
	await page.waitForTimeout(100);
	expect(state.answers).toEqual([]);
	// A later selection/draft must not be read when the queued callback finally runs.
	await page.getByRole('button', { name: /4 Another write-in/ }).click();
	await input.fill('newer unsent draft');
	await input.press('Escape');
	const details = state.details;
	// An unchanged-dialog poll must not invalidate work queued on this same pane.
	await expect.poll(() => state.details).toBeGreaterThan(details);
	await page.waitForTimeout(100);
	expect(state.answers).toEqual([]);
	expect(state.keys).toEqual([]);
	typed();
	await expect.poll(() => state.keys).toEqual([['tab']]);
	expect(state.answers).toEqual([]);
	keyed();
	await expect
		.poll(() => state.answers)
		.toEqual([{ index: 3, text: 'captured write-in', dialog: pickerIdentity(state), scope: '' }]);
	await expect(input).toHaveValue('newer unsent draft');
	expect(state.operations).toEqual([
		'type:start',
		'type:end',
		'keys:start',
		'keys:end',
		'answer:start',
		'answer:end'
	]);
	// Even if polling has not seen the answer replace the dialog, queued old keys are cancelled.
	await page.waitForTimeout(100);
	expect(state.keys).toEqual([['tab']]);
});

for (const replacement of ['pane', 'dialog', 'failed type']) {
	test(`terminal queued write-in cancels on ${replacement} and restores original text`, async ({
		page
	}) => {
		const state = await fixture(page, { paneView: 'terminal' });
		await openPane(page);
		const input = page.getByRole('textbox', { name: 'Send to this pane' });
		let release!: () => void;
		state.typeDelay = new Promise((r) => {
			release = r;
		});
		if (replacement === 'failed type') state.typeStatus = 409;
		await input.fill('earlier text');
		await input.press('Tab');
		await expect.poll(() => state.typeCalls.length).toBe(1);
		await page.getByRole('button', { name: /3 Other/ }).click();
		await input.fill('captured pending answer');
		await input.press('Enter');
		if (replacement === 'pane') {
			await openPane(page, 'b');
			await input.fill('B draft');
		} else if (replacement === 'dialog') {
			state.question = 'Replacement dialog';
			await expect(page.getByText('Replacement dialog', { exact: true })).toBeVisible({
				timeout: 10000
			});
		}
		release();
		await expect
			.poll(() => page.evaluate(() => localStorage.getItem('bordr-draft:a')))
			.toContain('captured pending answer');
		expect(state.answers).toEqual([]);
		expect(state.keys).toEqual([]);
		if (replacement === 'pane') await expect(input).toHaveValue('B draft');
		if (replacement === 'failed type')
			await expect
				.poll(() => page.evaluate(() => localStorage.getItem('bordr-draft:a')))
				.toBe('earlier text\ncaptured pending answer');
	});
}

test('refused queued terminal write-in retains its row and draft for an explicit retry', async ({
	page
}) => {
	const state = await fixture(page, { paneView: 'terminal' });
	await openPane(page);
	const input = page.getByRole('textbox', { name: 'Send to this pane' });
	await page.getByRole('button', { name: /3 Other/ }).click();
	state.answerStatus = 409;
	await input.fill('retry this write-in');
	await input.press('Enter');
	await expect.poll(() => state.answers.length).toBe(1);
	await expect(input).toHaveValue('retry this write-in');
	await expect(page.getByRole('button', { name: /3 Other/ })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	state.answerStatus = 200;
	await input.press('Enter');
	await expect.poll(() => state.answers.length).toBe(2);
	expect(state.answers.map(({ index, text }) => ({ index, text }))).toEqual([
		{ index: 3, text: 'retry this write-in' },
		{ index: 3, text: 'retry this write-in' }
	]);
	expect(state.typeCalls).toEqual([]);
	expect(state.keys).toEqual([]);
});

test('a fenced block copies with its line breaks and leaves nothing behind when it changes', async ({
	page
}) => {
	await page.addInitScript(() => {
		Object.defineProperty(navigator, 'clipboard', {
			value: { writeText: async (text: string) => localStorage.setItem('fixture-copied', text) }
		});
	});
	const state = await fixture(page);
	state.picker = false;
	// Starts with the fence, which is the shape {@html} cannot clear once it has moved.
	const block = (tail: string) => ({
		kind: 'text',
		text: '```ts\nline one\n\tline two\n```\n' + tail
	});
	state.extraBlocks = [block('first tail')];
	await openPane(page);
	const rows = page.locator('.transcript-rows');
	await expect(rows.locator('.fence pre code[data-lit="yes"]')).toHaveCount(1);
	await rows.locator('.fence').getByRole('button', { name: 'Copy code' }).click();
	await expect
		.poll(() => page.evaluate(() => localStorage.getItem('fixture-copied')))
		.toBe('line one\n\tline two');

	state.extraBlocks = [block('second tail')];
	state.detailSeq++;
	await page.evaluate(
		(agents) => window.dispatchEvent(new CustomEvent('fixture-agents', { detail: agents })),
		[{ ...agents[0], seq: state.detailSeq }]
	);
	await expect(rows.getByText('second tail')).toBeVisible();
	await expect(rows.getByText('first tail')).toHaveCount(0);
	await expect(rows.locator('.fence')).toHaveCount(1);
	// The button just clicked was replaced with the text. Its successor takes the
	// focus over, so the next Enter is still a copy and not an answer to a question.
	await expect(rows.locator('.fence').getByRole('button')).toBeFocused();
});

test('the keyboard leaves a ! command alone but still helps with a message', async ({ page }) => {
	const state = await fixture(page);
	state.picker = false;
	await openPane(page);
	const composer = page.locator('textarea').first();
	await composer.fill('! echo');
	await expect(composer).toHaveAttribute('autocapitalize', 'off');
	await expect(composer).toHaveAttribute('autocorrect', 'off');
	await expect(composer).toHaveAttribute('autocomplete', 'off');
	await expect(composer).toHaveAttribute('spellcheck', 'false');
	await composer.fill('a message');
	await expect(composer).not.toHaveAttribute('autocapitalize', 'off');
	await expect(composer).not.toHaveAttribute('autocorrect', 'off');
	await expect(composer).not.toHaveAttribute('autocomplete', 'off');
	await expect(composer).not.toHaveAttribute('spellcheck', 'false');
});

test('a ! typed into a question is text, so the keyboard keeps helping', async ({ page }) => {
	// The fixture's question is on screen: the draft is typed into it, not run.
	await fixture(page);
	await openPane(page);
	const composer = page.locator('textarea').first();
	await composer.fill('! not a command');
	await expect(composer).toHaveValue('! not a command');
	await expect(composer).not.toHaveAttribute('autocapitalize', 'off');
	await expect(composer).not.toHaveAttribute('autocorrect', 'off');
});

test('copying over plain http selects the text, hands focus back and says when it failed', async ({
	page
}) => {
	await page.addInitScript(() => {
		// No secure context means no clipboard API, which is bordr on a LAN address.
		Object.defineProperty(window, 'isSecureContext', { value: false });
		document.execCommand = () => {
			const area = document.activeElement as HTMLTextAreaElement;
			localStorage.setItem(
				'fixture-copied',
				area.value.slice(area.selectionStart, area.selectionEnd)
			);
			return localStorage.getItem('fixture-copy-fails') !== 'yes';
		};
	});
	const state = await fixture(page);
	state.picker = false;
	state.extraBlocks = [{ kind: 'text', text: '```ts\nline one\n\tline two\n```\ntail' }];
	await openPane(page);
	const fence = page.locator('.transcript-rows .fence');
	await expect(fence.locator('pre code[data-lit="yes"]')).toHaveCount(1);

	await fence.getByRole('button', { name: 'Copy code' }).focus();
	// How far down the window the button is, whichever element does the scrolling.
	const before = (await fence.getByRole('button').boundingBox())?.y;
	await page.keyboard.press('Enter');
	await expect
		.poll(() => page.evaluate(() => localStorage.getItem('fixture-copied')))
		.toBe('line one\n\tline two');
	// Back on the button: left on the page body, the next Enter would answer
	// whatever question was on screen instead of copying again.
	await expect(fence.getByRole('button', { name: 'Copied' })).toBeFocused();
	expect((await fence.getByRole('button').boundingBox())?.y).toBe(before);
	await expect(page.locator('body > textarea')).toHaveCount(0);

	await page.evaluate(() => localStorage.setItem('fixture-copy-fails', 'yes'));
	await page.keyboard.press('Enter');
	await expect(fence.getByRole('button', { name: 'Failed' })).toBeFocused();
	await expect(fence.locator('[aria-live]')).toHaveText('Failed');
});

test('a line that reaches the edge scrolls clear of the copy button', async ({ page }) => {
	const state = await fixture(page);
	state.picker = false;
	const long = `echo ${'x'.repeat(400)}END`;
	state.extraBlocks = [
		{ kind: 'text', text: '```sh\n' + long + '\n```\ntail' },
		{ kind: 'text', text: '<pre>a bare block</pre>' },
		{
			kind: 'tool',
			name: 'Bash',
			summary: 'long command',
			input: { command: long },
			result: null,
			diffs: []
		}
	];
	await openPane(page);
	const rows = page.locator('.transcript-rows');
	await rows.locator('details.group > summary').click();
	const command = rows.locator('details.tool').filter({ hasText: 'long command' });
	await command.locator('summary').click();
	// How far the end of the code stops short of the button, scrolled all the way.
	const gap = (pre: Element) => {
		pre.scrollLeft = pre.scrollWidth;
		// The last text node, not the element: the element includes the room kept clear.
		const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
		let last: Node | null = null;
		while (walker.nextNode()) last = walker.currentNode;
		const text = document.createRange();
		text.selectNodeContents(last!);
		const button = pre.closest('.fence, .wrap')!.querySelector('button')!;
		return button.getBoundingClientRect().left - text.getBoundingClientRect().right;
	};
	// A bare <pre> the agent wrote as HTML is not a fence: it has nothing to keep
	// the corner clear with, so it gets no button to hide under.
	await expect(rows.locator('pre', { hasText: 'a bare block' })).toHaveCount(1);
	await expect(rows.locator('.fence')).toHaveCount(1);
	// A fenced block scrolls inside itself; the room has to be part of what scrolls.
	const fence = rows.locator('.fence pre');
	expect(await fence.evaluate((pre) => pre.scrollWidth > pre.clientWidth)).toBe(true);
	for (const pre of [fence, command.locator('.wrap pre.code')]) {
		await expect(pre).toHaveCount(1);
		expect(await pre.evaluate(gap)).toBeGreaterThanOrEqual(0);
	}
});

test('a Codex command shows its own text and its output on a narrow phone', async ({ page }) => {
	await page.setViewportSize({ width: 320, height: 640 });
	const state = await fixture(page, { showWork: true });
	state.picker = false;
	state.extraBlocks = [
		{
			kind: 'tool',
			name: 'exec_command',
			summary: 'git status',
			input: { cmd: 'git status' },
			result: { text: 'working tree clean', isError: false, truncatedLines: 0 },
			diffs: []
		}
	];
	await openPane(page);
	await page.locator('.transcript-rows details.group > summary').click();
	const tool = page.locator('details.tool').filter({ hasText: 'git status' }).first();
	await tool.locator('summary').click({ timeout: 4000 });
	await expect(tool.locator('.body')).toContainText('working tree clean');
	await expect(tool.locator('.body')).toContainText('git status');
});

test('an image-only Codex prompt renders and expands on a phone', async ({ page }) => {
	await page.setViewportSize({ width: 360, height: 720 });
	const state = await fixture(page, { compactImages: true });
	state.picker = false;
	state.rollout = JSON.stringify({
		type: 'response_item',
		payload: {
			type: 'message',
			role: 'user',
			content: [
				{
					type: 'input_image',
					image_url:
						'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
				}
			]
		}
	});
	await openPane(page);
	const photo = page.getByRole('img', { name: 'photo', exact: true });
	await expect(photo).toBeVisible();
	await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
	await photo.click();
	await expect(page.locator('button.frame').filter({ has: photo })).toHaveAttribute(
		'aria-expanded',
		'true'
	);
});

for (const bubbles of [true, false]) {
	test(`consecutive tools fold inside a reply and across turns, bubbles ${bubbles}`, async ({
		page
	}) => {
		const state = await fixture(page, {
			showWork: true,
			groupTools: true,
			bubbles,
			showThinking: false
		});
		state.picker = false;
		const tool = (name: string) => ({
			kind: 'tool',
			name,
			summary: name,
			input: { command: name },
			result: null,
			diffs: []
		});
		state.extraBlocks = [
			tool('Read'),
			tool('Read'),
			{ kind: 'text', text: 'Middle reply' },
			tool('Single'),
			{ kind: 'text', text: 'Last reply' },
			tool('Edit'),
			{ kind: 'thinking', text: 'hidden' }
		];
		state.followingBlocks = [tool('Next')];
		await openPane(page);
		const rows = page.locator('.transcript-rows');
		const groups = rows.locator('details.group');
		await expect(groups).toHaveCount(2, { timeout: 2500 });
		await expect(groups.first().locator(':scope > summary')).toHaveText(/2\s+Read/);
		await expect(groups.last().locator('details.tool')).toHaveCount(3);
		await expect(rows.getByText('Middle reply', { exact: true })).toBeVisible();
		await expect(rows.locator('details.tool').filter({ hasText: 'Single' })).toBeVisible();
		await groups.first().locator(':scope > summary').click();
		await expect(groups.first().locator('details.tool')).toHaveCount(2);
	});
}

test('turning off grouping leaves adjacent Codex calls individually visible', async ({ page }) => {
	const state = await fixture(page, { showWork: true, groupTools: false });
	state.picker = false;
	state.rollout = ['one', 'two']
		.map((cmd) =>
			JSON.stringify({
				type: 'response_item',
				payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd }) }
			})
		)
		.join('\n');
	await openPane(page);
	const rows = page.locator('.transcript-rows');
	await expect(rows.locator('details.group')).toHaveCount(0);
	await expect(rows.locator('details.tool:visible')).toHaveCount(3);
});

test('a refused send is reported on its own pane and not on the next one', async ({ page }) => {
	const state = await fixture(page);
	state.picker = false;
	state.promptStatus = 409;
	await openPane(page);
	const composer = page.locator('textarea').first();
	await composer.fill('refused fixture send');
	await composer.press('Control+Enter');
	const notice = page.getByRole('status').filter({ hasText: 'Not confirmed yet' });
	await expect(notice).toBeVisible();
	await openPane(page, 'b');
	await expect(notice).toHaveCount(0);
});

const failedReads: [string, (route: Route) => Promise<void>][] = [
	['drops', (route) => route.abort()],
	['is refused', (route) => route.fulfill({ status: 503, json: { message: 'fixture outage' } })],
	['arrives cut short', (route) => route.fulfill({ contentType: 'application/json', body: '{' })]
];
for (const [how, reply] of failedReads) {
	test(`a question re-read that ${how} says nothing was sent`, async ({ page }) => {
		const state = await fixture(page);
		await openPane(page);
		await focusPage(page);
		let failing = true;
		// Only the re-read before an answer: the page's own loads carry `?bytes=`.
		await page.route(/\/api\/agents\/a$/, (route) => (failing ? reply(route) : route.fallback()));
		const notice = page.getByRole('status').filter({ hasText: 'Nothing was sent' });
		// Pressed until it takes: a detail refresh landing mid-read drops that press.
		await expect(async () => {
			await page.keyboard.press('Enter');
			await expect(notice).toHaveText('Could not read the question again. Nothing was sent.', {
				timeout: 1000
			});
		}).toPass();
		expect(state.answers).toEqual([]);
		// The retry that lands must not leave that notice over an answer that did go.
		failing = false;
		await expect(async () => {
			if (state.answers.length === 0) await page.keyboard.press('Enter');
			await expect.poll(() => state.answers.length, { timeout: 1000 }).toBe(1);
		}).toPass();
		await expect(notice).toHaveCount(0);
	});
}

test('a question re-read left behind does not hold the next pane up on its body', async ({
	page
}) => {
	const state = await fixture(page);
	await openPane(page);
	await focusPage(page);
	// A route can only reply whole, so pane a's reply is built in the page: headers
	// when asked for, then a body that never ends.
	await page.evaluate(() => {
		const real = window.fetch;
		window.fetch = Object.assign(
			(input: RequestInfo | URL, init?: RequestInit) =>
				input === '/api/agents/a'
					? new Promise<Response>((resolve) => {
							Object.assign(window, {
								sendHeaders: () => resolve(new Response(new ReadableStream()))
							});
						})
					: real(input, init),
			real
		);
	});
	await page.keyboard.press('Enter');
	await page.waitForFunction(() => 'sendHeaders' in window);
	await openPane(page, 'b');
	await focusPage(page);
	await page.evaluate(() => (window as Window & { sendHeaders?: () => void }).sendHeaders?.());
	await page.keyboard.press('ArrowDown');
	await expect.poll(() => state.keyPanes).toEqual(['b']);
	expect(state.answers).toEqual([]);
});

test('an unconfirmed send leaves the scrollback open on another pane alone', async ({ page }) => {
	const state = await fixture(page);
	state.picker = false;
	state.degraded = 'snapshot';
	state.promptStatus = 504;
	let release!: () => void;
	state.promptDelay = new Promise((resolve) => (release = resolve));
	await openPane(page);
	const composer = page.locator('textarea').first();
	await composer.fill('slow fixture send');
	await composer.press('Control+Enter');
	await expect.poll(() => state.promptCalls.length).toBe(1);
	await openPane(page, 'b');
	await page.getByRole('button', { name: 'Load scrollback' }).click();
	const live = page.getByRole('button', { name: 'Back to live view' });
	await expect(live).toBeVisible();
	release();
	await expect
		.poll(() =>
			page.evaluate(
				() => JSON.parse(localStorage.getItem('bordr-pending:a') ?? '[]')[0]?.state as string
			)
		)
		.toBe('unconfirmed');
	await expect(live).toBeVisible();
});

for (const [name, target, path] of [
	['a result', 'a[href="/a/b"]', '/a/b'],
	['the conversation search link', 'a[href^="/search?q="]', '/search']
]) {
	test(`${name} in the drawer find box replaces history, so Home stays one step`, async ({
		page
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await fixture(page);
		await page.goto('/');
		await move(page, '/settings');
		const drawer = page.getByRole('button', { name: /Session list|Workspaces/, exact: true });
		await drawer.first().click();
		await page.getByRole('searchbox', { name: 'Find in the session list' }).fill('Fixture b');
		const depth = await page.evaluate(() => history.length);

		await page.locator(`ul:has(a[href^="/search?q="]) ${target}`).click();
		await expect.poll(() => new URL(page.url()).pathname).toBe(path);
		expect(await page.evaluate(() => history.length)).toBe(depth);

		await drawer.first().click();
		await page.getByRole('link', { name: 'Home — all agents' }).click();
		await expect.poll(() => new URL(page.url()).pathname).toBe('/');
	});
}

test('the home find box keeps a pending share, and leaves an IME Enter alone', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await fixture(page);
	const share = '?shared=one.png&text=hello';
	await page.goto(`/${share}`);
	const box = page.getByRole('searchbox', { name: 'Find a space, agent or terminal' });
	await box.fill('Fixture b');
	const results = page.locator('ul:has(a[href^="/search?q="])');
	await expect(results.locator('a[href^="/a/b"]')).toHaveAttribute('href', `/a/b${share}`);
	await expect(results.locator('a[href^="/search"]')).toHaveAttribute(
		'href',
		'/search?q=Fixture%20b'
	);

	await box.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
	await expect(box).toHaveValue('Fixture b');
	expect(new URL(page.url()).pathname).toBe('/');

	// The pane takes the share and then drops it from the URL, so the request is
	// the proof it arrived: sampling the query in between is a race.
	const claimed = page.waitForRequest('**/api/uploads/one.png');
	await box.press('Enter');
	await claimed;
	await expect.poll(() => new URL(page.url()).pathname + new URL(page.url()).search).toBe('/a/b');
});

test('Core keeps New tab reachable on a narrow phone, and says when it could not open one', async ({
	page
}) => {
	await page.setViewportSize({ width: 320, height: 640 });
	await fixture(page, { tabStrip: 'always' });
	let calls = 0;
	await page.route('**/api/tabs', (route) => {
		expect(route.request().postDataJSON()).toEqual({ workspaceId: 'w', paneId: 'a' });
		return ++calls === 1
			? route.fulfill({ status: 409, json: {} })
			: route.fulfill({ json: { paneId: 'b' } });
	});
	await openPane(page);
	await page.evaluate(() => window.dispatchEvent(new Event('fixture-core')));
	const add = page.getByRole('button', { name: 'New tab in Fixture' });
	await expect(add).toBeInViewport({ ratio: 1 });
	await add.click();
	await expect(page.getByText(/Couldn’t open a new tab/)).toBeVisible();
	await add.click();
	await expect(page).toHaveURL(/\/a\/b$/);
});

test('the machines divider follows the pointer with the find box above it', async ({ page }) => {
	await fixture(page);
	await openPane(page);
	const handle = page.getByRole('button', { name: /Resize the machines section/ });
	const centre = async () => {
		const box = (await handle.boundingBox())!;
		return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	};
	const start = await centre();
	await page.mouse.move(start.x, start.y);
	await page.mouse.down();
	for (const y of [start.y + 60, start.y + 50]) {
		await page.mouse.move(start.x, y);
		await expect.poll(async () => Math.abs((await centre()).y - y)).toBeLessThan(5);
	}
	await page.mouse.up();
});
