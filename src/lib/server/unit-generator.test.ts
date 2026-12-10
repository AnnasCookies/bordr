import { afterEach, expect, it } from 'vitest';
import {
	chmodSync,
	mkdtempSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
	existsSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const temporary: string[] = [];
afterEach(() => {
	for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function generate(args: string[], installed: { tui?: boolean; core?: boolean } = { tui: true }) {
	const root = mkdtempSync(join(tmpdir(), 'bordr-units-'));
	temporary.push(root);
	const bin = join(root, 'bin');
	const units = join(root, 'units');
	const polkit = join(root, 'polkit');
	for (const dir of [bin, units, polkit]) mkdirSync(dir);
	for (const [name, script] of Object.entries({
		getent: "printf 'fixture:x:1000:1000:Fixture:/fixture:/bin/sh\\n'",
		id: 'if [ "$1" = -u ]; then printf "0\\n"; else printf "fixture\\n"; fi',
		systemctl: 'printf "%s\\n" "$*" >> "$CALLS"',
		...(installed.tui ? { herdr: 'exit 0' } : {}),
		...(installed.core ? { 'herdr-core': 'exit 0' } : {})
	})) {
		const path = join(bin, name);
		writeFileSync(path, `#!/usr/bin/env bash\n${script}\n`);
		chmodSync(path, 0o755);
	}
	const calls = join(root, 'calls');
	const result = spawnSync(
		'bash',
		[resolve('deploy/install-system-units.sh'), '--user', 'fixture', ...args],
		{
			encoding: 'utf8',
			env: {
				...process.env,
				PATH: bin + delimiter + process.env.PATH,
				SYSTEMD_SYSTEM_DIR: units,
				POLKIT_RULES_DIR: polkit,
				BUN_BIN: process.execPath,
				// Absent unless installed above, whatever this machine has.
				HERDR_BIN: join(bin, 'herdr'),
				HC_BIN: join(bin, 'herdr-core'),
				CALLS: calls
			}
		}
	);
	return { result, units, polkit, calls };
}

// The installer is deliberately Linux/systemd-only; this is not a Windows runtime claim.
it.skipIf(process.platform === 'win32').each([
	{ args: [] as string[], name: 'bordr', env: '.env', session: 'main', herdr: true },
	{
		args: ['--bordr-only', '--session', 'default'],
		name: 'bordr',
		env: '.env',
		session: 'default',
		herdr: false
	},
	{
		args: ['--instance', 'dulce', '--session', 'dulce'],
		name: 'bordr-dulce',
		env: '.env.dulce',
		session: 'dulce',
		herdr: false
	}
])(
	'renders isolated $name units without restarting services',
	({ args, name, env, session, herdr }) => {
		const { result, units, polkit, calls } = generate(args);
		expect(result.status).toBe(0);
		const unit = readFileSync(join(units, `${name}.service`), 'utf8');
		expect(
			unit
				.split('\n')
				.filter((line) => !line.trimStart().startsWith('#'))
				.join('\n')
		).not.toMatch(/__[A-Z_]+__/);
		expect(unit).toContain(`RuntimeDirectory=${name}\nRuntimeDirectoryMode=0700`);
		expect(unit).toContain(`Environment=SOCKET_PATH=/run/${name}/bordr.sock`);
		expect(unit).toContain(`EnvironmentFile=${resolve(env)}`);
		expect(unit).toContain(`Environment=BORDR_DATA_DIR=/fixture/.local/state/${name}`);
		expect(unit).toContain(`/fixture/.local/lib/${name}/index.js`);
		const socket =
			session === 'default'
				? '/fixture/.config/herdr/herdr.sock'
				: `/fixture/.config/herdr/sessions/${session}/herdr.sock`;
		expect(unit).toContain(`Environment=HERDR_SOCKET=${socket}`);
		expect(unit).toContain('Environment=HERDR_BACKEND=tui');
		expect(existsSync(join(units, 'herdr-session.service'))).toBe(herdr);
		const rule = readFileSync(join(polkit, `50-${name}.rules`), 'utf8');
		expect(rule).toContain(`unit === '${name}.service'`);
		if (name === 'bordr') {
			expect(rule).toContain("unit === 'herdr-session.service'");
			expect(unit).not.toContain('--no-env-file');
		} else {
			expect(rule).not.toContain('herdr-session.service');
			expect(unit).toContain('--no-env-file');
		}
		expect(result.stdout).toContain(`systemctl --user disable --now ${name}`);
		if (!herdr) expect(result.stdout).not.toContain('disable --now herdr-session');
		expect(readFileSync(calls, 'utf8')).toBe('daemon-reload\n');
	}
);

it.skipIf(process.platform === 'win32')(
	'Bun named-service mode cannot inherit production dotenv values',
	() => {
		const root = mkdtempSync(join(tmpdir(), 'bordr-env-isolation-'));
		temporary.push(root);
		writeFileSync(join(root, '.env'), 'BORDR_UNIT_TEST_PROD_ONLY=fixture-production\n');
		const env: NodeJS.ProcessEnv = { ...process.env, BORDR_UNIT_TEST_INSTANCE: 'fixture-dev' };
		delete env.BORDR_UNIT_TEST_PROD_ONLY;
		const script =
			'console.log(JSON.stringify({prod:process.env.BORDR_UNIT_TEST_PROD_ONLY??null,instance:process.env.BORDR_UNIT_TEST_INSTANCE}))';
		const control = spawnSync('bun', ['-e', script], { cwd: root, env, encoding: 'utf8' });
		const isolated = spawnSync('bun', ['--no-env-file', '-e', script], {
			cwd: root,
			env,
			encoding: 'utf8'
		});
		expect(control.status).toBe(0);
		expect(JSON.parse(control.stdout)).toEqual({
			prod: 'fixture-production',
			instance: 'fixture-dev'
		});
		expect(isolated.status).toBe(0);
		expect(JSON.parse(isolated.stdout)).toEqual({ prod: null, instance: 'fixture-dev' });
	}
);

it.skipIf(process.platform === 'win32').each([
	{ why: 'asked for', args: ['--backend', 'core'], installed: { tui: true, core: true } },
	{ why: 'the only herdr installed', args: [] as string[], installed: { core: true } }
])('points bordr at herdr-core, with no herdr unit, when core is $why', ({ args, installed }) => {
	const { result, units, polkit } = generate(args, installed);
	expect(result.status).toBe(0);
	const unit = readFileSync(join(units, 'bordr.service'), 'utf8');
	expect(unit).toContain('Environment=HERDR_SOCKET=/run/user/0/herdr-core/default.sock');
	expect(unit).toContain('Environment=HERDR_BACKEND=core');
	// hc runs its own core; bordr must not install or be granted a herdr unit.
	expect(existsSync(join(units, 'herdr-session.service'))).toBe(false);
	expect(readFileSync(join(polkit, '50-bordr.rules'), 'utf8')).not.toContain('herdr-session');
	// No --session: core's own default session, never the TUI's `main`.
	expect(result.stdout).toMatch(/^ {2}hc server start/m);
	expect(result.stdout).not.toContain('herdr-session');
});

// A named instance on core drives its own core (HC_SESSION), not the default
// one: a hard-coded default.sock once put every named instance on the default core.
it.skipIf(process.platform === 'win32')(
	'points a named core instance at its own core session',
	() => {
		const { result, units, polkit } = generate(
			['--instance', 'work', '--session', 'work', '--backend', 'core'],
			{ tui: true, core: true }
		);
		expect(result.status).toBe(0);
		const unit = readFileSync(join(units, 'bordr-work.service'), 'utf8');
		expect(unit).toContain('Environment=HERDR_SOCKET=/run/user/0/herdr-core/work.sock');
		expect(unit).not.toContain('herdr-core/default.sock');
		expect(unit).toContain('Environment=HERDR_BACKEND=core');
		expect(existsSync(join(units, 'herdr-session.service'))).toBe(false);
		expect(readFileSync(join(polkit, '50-bordr-work.rules'), 'utf8')).not.toContain(
			'herdr-session'
		);
		expect(result.stdout).toContain('HC_SESSION=work hc server start');
		// The fixture has no core running: re-running an old `--session main`
		// command line must not silently move bordr to a core that is not there.
		expect(result.stderr).toContain(
			'no herdr core is listening at /run/user/0/herdr-core/work.sock'
		);
	}
);

it.skipIf(process.platform === 'win32')(
	'asks for --backend when both herdrs are installed and nobody can be asked',
	() => {
		const { result, units, calls } = generate([], { tui: true, core: true });
		expect(result.status).toBe(2);
		expect(result.stderr).toContain('--backend tui or --backend core');
		expect(existsSync(join(units, 'bordr.service'))).toBe(false);
		expect(existsSync(calls)).toBe(false);
	}
);

it.skipIf(process.platform === 'win32')('rejects an unknown backend', () => {
	const { result, units } = generate(['--backend', 'tmux']);
	expect(result.status).toBe(2);
	expect(existsSync(join(units, 'bordr.service'))).toBe(false);
});

it.skipIf(process.platform === 'win32')(
	'rejects an unsafe instance before installing anything',
	() => {
		const { result, units, calls } = generate(['--instance', '../escape']);
		expect(result.status).toBe(2);
		expect(existsSync(join(units, 'bordr.service'))).toBe(false);
		expect(existsSync(calls)).toBe(false);
	}
);
