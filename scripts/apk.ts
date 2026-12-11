#!/usr/bin/env bun
/**
 * Build the Android app without installing a JDK or the Android SDK.
 *
 * Usage: bun run apk [--no-tests] [--signing-dir <dir>] [--cache-dir <dir>]
 *
 * Gradle runs inside a public Android SDK image pinned by digest, so the same
 * command gives the same toolchain on every machine. Docker is the only thing
 * the host needs.
 *
 * The APK is signed with a key this script generates on first use and keeps
 * OUTSIDE the repository. It has to be the same key every time: Android
 * refuses to install an update over an app signed by a different one, so a
 * key made fresh per build would make every rebuild an uninstall.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/** ghcr.io/cirruslabs/android-sdk:36 (JDK 21, platform 36, build-tools 36.0.0). */
const IMAGE =
	'ghcr.io/cirruslabs/android-sdk@sha256:f9b3ea9ed2b5fc9522adae82c7b4622ab7aa54207ef532c8e615a347dca08f31';

const KEYSTORE = 'bordr-local.jks';
const KEY_ALIAS = 'bordr';

interface Options {
	tests: boolean;
	signingDir: string;
	cacheDir: string;
}

function fail(message: string): never {
	console.error(`apk: ${message}`);
	process.exit(1);
}

function parseArgs(argv: string[]): Options {
	const options: Options = {
		tests: true,
		signingDir: path.join(homedir(), '.config', 'bordr', 'android-signing'),
		cacheDir: path.join(homedir(), '.cache', 'bordr', 'android')
	};
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg === '--no-tests') options.tests = false;
		else if (arg === '--signing-dir' || arg === '--cache-dir') {
			const value = argv[++index];
			if (!value) fail(`${arg} needs a directory`);
			if (arg === '--signing-dir') options.signingDir = path.resolve(value);
			else options.cacheDir = path.resolve(value);
		} else if (arg === '--help' || arg === '-h') {
			console.log('usage: bun run apk [--no-tests] [--signing-dir <dir>] [--cache-dir <dir>]');
			process.exit(0);
		} else fail(`unknown argument ${arg}`);
	}
	return options;
}

const root = path.resolve(import.meta.dirname, '..');
const androidDir = path.join(root, 'android');
const options = parseArgs(process.argv.slice(2));

/**
 * Run one command in the SDK image, as the calling user so nothing in the
 * checkout ends up owned by root. Windows has no uid to pass, and Docker
 * Desktop maps ownership there itself.
 */
function inContainer(
	command: string[],
	extra: { mounts?: string[]; env?: Record<string, string>; capture?: boolean } = {}
): { status: number; stdout: string } {
	const user =
		typeof process.getuid === 'function' && typeof process.getgid === 'function'
			? ['--user', `${process.getuid()}:${process.getgid()}`]
			: [];
	const mounts = [
		`${androidDir}:/work`,
		`${options.cacheDir}:/cache`,
		`${options.signingDir}:/signing`,
		...(extra.mounts ?? [])
	].flatMap((mount) => ['-v', mount]);
	// Named, never given a value: Docker copies each from this process, so a
	// password is not an argument anyone can read off the process list.
	const passed = Object.keys(extra.env ?? {}).flatMap((name) => ['-e', name]);
	const result = spawnSync(
		'docker',
		[
			'run',
			'--rm',
			...user,
			...mounts,
			'-e',
			'HOME=/cache/home',
			'-e',
			'GRADLE_USER_HOME=/cache/gradle',
			...passed,
			'-w',
			'/work',
			IMAGE,
			...command
		],
		{
			stdio: ['ignore', extra.capture ? 'pipe' : 'inherit', 'inherit'],
			encoding: 'utf8',
			env: { ...process.env, ...extra.env }
		}
	);
	if (result.error) fail(`docker could not be started: ${result.error.message}`);
	return { status: result.status ?? 1, stdout: result.stdout ?? '' };
}

function ensureDocker(): void {
	const probe = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], {
		encoding: 'utf8'
	});
	if (probe.error || probe.status !== 0)
		fail('Docker is not available. Install it and make sure the daemon is running.');
}

/** A keystore and the password that opens it, made once per machine. */
function ensureSigningKey(): void {
	const properties = path.join(options.signingDir, 'signing.properties');
	if (existsSync(properties) && existsSync(path.join(options.signingDir, KEYSTORE))) return;

	const password = randomBytes(24).toString('hex');
	console.log(`apk: generating a signing key in ${options.signingDir}`);
	const made = inContainer(
		[
			'keytool',
			'-genkeypair',
			'-keystore',
			`/signing/${KEYSTORE}`,
			'-storetype',
			'PKCS12',
			'-alias',
			KEY_ALIAS,
			'-keyalg',
			'RSA',
			'-keysize',
			'4096',
			'-validity',
			'10000',
			'-dname',
			'CN=bordr local build',
			'-storepass:env',
			'BORDR_STOREPASS',
			'-keypass:env',
			'BORDR_STOREPASS'
		],
		{ env: { BORDR_STOREPASS: password } }
	);
	if (made.status !== 0) fail('keytool could not create the signing key');
	writeFileSync(
		properties,
		[
			`storeFile=${KEYSTORE}`,
			`storePassword=${password}`,
			`keyAlias=${KEY_ALIAS}`,
			`keyPassword=${password}`,
			''
		].join('\n'),
		{ mode: 0o600 }
	);
}

function versionName(): string {
	const gradle = readFileSync(path.join(androidDir, 'app', 'build.gradle.kts'), 'utf8');
	return /versionName\s*=\s*"([^"]+)"/.exec(gradle)?.[1] ?? '0.0.0';
}

ensureDocker();
mkdirSync(path.join(options.cacheDir, 'home'), { recursive: true });
mkdirSync(path.join(options.cacheDir, 'gradle'), { recursive: true });
mkdirSync(options.signingDir, { recursive: true, mode: 0o700 });
ensureSigningKey();

const tasks = options.tests ? ['testReleaseUnitTest', 'assembleRelease'] : ['assembleRelease'];
const built = inContainer([
	'./gradlew',
	'--no-daemon',
	'--console=plain',
	'-Pbordr.signingDir=/signing',
	...tasks
]);
if (built.status !== 0) fail(`the Gradle build failed (exit ${built.status})`);

const apk = path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
if (!existsSync(apk)) fail(`the build finished but ${apk} is missing`);

const dist = path.join(androidDir, 'dist');
mkdirSync(dist, { recursive: true });
const named = path.join(dist, `bordr-android-${versionName()}.apk`);
copyFileSync(apk, named);

// What the APK says about itself, kept beside it: the package, the launcher
// activity and the widget receiver are what a phone acts on, so they are
// checked on the artefact rather than assumed from the manifest source.
const aapt2 = '/opt/android-sdk-linux/build-tools/36.0.0/aapt2';
const inImage = `/work/dist/${path.basename(named)}`;
const badging = inContainer([aapt2, 'dump', 'badging', inImage], { capture: true });
const manifest = inContainer([aapt2, 'dump', 'xmltree', '--file', 'AndroidManifest.xml', inImage], {
	capture: true
});
if (badging.status !== 0 || manifest.status !== 0) fail('aapt2 could not read the built APK');
writeFileSync(path.join(dist, 'badging.txt'), badging.stdout);
writeFileSync(path.join(dist, 'manifest.txt'), manifest.stdout);

const sha256 = createHash('sha256').update(readFileSync(named)).digest('hex');
const summary = badging.stdout
	.split('\n')
	.filter((line) => /^(package|sdkVersion|targetSdkVersion|launchable-activity):/.test(line));
console.log(`\napk: ${named}`);
console.log(`apk: sha256 ${sha256}`);
for (const line of summary) console.log(`apk: ${line}`);
if (options.tests)
	console.log(
		`apk: widget images in ${path.join(androidDir, 'app', 'build', 'outputs', 'widget')}`
	);
