import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import ToolDetail from './tool-detail.svelte';

/** The formatted view's text, with the highlighter's markup taken out. */
const shown = (name: string, input: Record<string, unknown>) =>
	render(ToolDetail, { props: { name, input } }).body.replace(/<[^>]*>/g, '');

describe('the formatted detail of a shell call', () => {
	it('shows an older call whose arguments were a plain command', () => {
		expect(shown('exec_command', { input: 'uptime' })).toContain('uptime');
	});

	it('shows a shell_command call as its command rather than as JSON', () => {
		const body = shown('shell_command', { command: 'uptime' });
		expect(body).toContain('uptime');
		expect(body).not.toContain('"command"');
	});
});
