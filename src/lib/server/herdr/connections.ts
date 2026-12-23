import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { HerdrClient } from './client';
import { CoreClient } from './core';
import { coreCall } from './core-wire';
import { listMachines, refreshCoreMachines, type Machine } from './machines';
import { imageType } from '../transcript/sent-files';
import { MAX_TAIL_BYTES, QUESTION_LINE_PATTERN, QUESTION_LINES_BYTES } from '../transcript/tail';

/**
 * A herdr server on another host, reached through its own unix socket.
 *
 * herdr's socket API has no machine concept — machines are a client feature,
 * and each host runs its own server. So bordr does what the TUI does: it
 * connects to each one. The transport is an SSH unix-socket forward, which
 * means the wire protocol is byte-for-byte the local one and every existing
 * request, subscription and read works unchanged.
 *
 *   ssh -fnNT -L <local.sock>:<remote.sock> <target>
 *
 * Verified against a live herdr 0.9.0 on tm-dev: ping, pane.list and
 * agent.read all answer over the forward.
 */
export interface Connection {
	machine: Machine;
	socketPath: string;
	client: HerdrClient;
	/** Null until the first successful call; set when a connection fails. */
	error: string | null;
}

/**
 * Which bordr this is, as a short stable name.
 *
 * One host can run several instances — `bordr` and a named one such as
 * `bordr-work` side by side — as one user, so a per-user runtime
 * directory made their forwards collide: one instance's connect deleted the
 * `<machine>.sock` the other was using and cancelled its forward through the
 * shared control master. The data directory is what already makes an
 * instance itself (its read state, push subscriptions and uploads live
 * there), and the port separates two that were pointed at one directory by
 * mistake. Hashed because a path is too long for a unix socket's name.
 */
function instanceKey(): string {
	const dataDir = resolve(process.env.BORDR_DATA_DIR ?? join(process.cwd(), '.data'));
	return createHash('sha256')
		.update(`${dataDir}\0${process.env.PORT ?? ''}`)
		.digest('hex')
		.slice(0, 12);
}

/**
 * Refuse a directory someone else could swap sockets in.
 *
 * `mkdirSync`'s mode applies only to a directory it creates, so an existing
 * one is checked rather than trusted. That matters most on the `tmpdir()`
 * fallback, where any local user can create `bordr-machines` first and wait
 * for bordr to put its control sockets inside. A symlink or another owner is
 * refused outright; a directory of our own that has loosened is tightened.
 */
function ensurePrivateDir(path: string): void {
	mkdirSync(path, { recursive: true, mode: 0o700 });
	const stat = lstatSync(path);
	if (stat.isSymbolicLink() || !stat.isDirectory()) {
		throw new Error(`${path} is not a directory`);
	}
	// No uid and no meaningful mode bits on Windows, where there is also no
	// ssh control master to protect.
	if (typeof process.getuid !== 'function') return;
	if (stat.uid !== process.getuid()) {
		throw new Error(`${path} is owned by uid ${stat.uid}, not this user`);
	}
	if ((stat.mode & 0o077) !== 0) chmodSync(path, 0o700);
}

/** Where this instance keeps its forwarded sockets and control masters. */
export function runtimeDir(): string {
	const base = join(process.env.XDG_RUNTIME_DIR || tmpdir(), 'bordr-machines');
	const dir = join(base, instanceKey());
	ensurePrivateDir(base);
	ensurePrivateDir(dir);
	return dir;
}

/**
 * ssh's argument list, with the target where ssh cannot mistake it for an
 * option.
 *
 * The target comes from herdr's endpoints file. `listMachines` already
 * refuses one that starts with `-`, and `--` makes that true of every spawn
 * whatever the list lets through: a target of `-oProxyCommand=…` would
 * otherwise be read as an option and run a local command.
 */
export function sshArgs(
	options: readonly string[],
	target: string,
	command: string[] = []
): string[] {
	return [...options, '--', target, ...command];
}

/** Stop a child that outlived its budget, so a hung ssh is not left behind. */
function killOnTimeout(
	child: ReturnType<typeof spawn>,
	ms: number,
	onTimeout: () => void
): () => void {
	const timer = setTimeout(() => {
		child.kill();
		onTimeout();
	}, ms);
	return () => clearTimeout(timer);
}

/** Cache and SSH paths belong to a target/session, never just an editable id. */
export function connectionKey(machine: Machine): string {
	return createHash('sha256')
		.update(JSON.stringify([machine.id, machine.target, machine.session]))
		.digest('hex')
		.slice(0, 24);
}

function permitted(machine: Machine): boolean {
	return listMachines().some(
		(current) => current.enabled && connectionKey(current) === connectionKey(machine)
	);
}

const connections = new Map<string, Connection>();
const starting = new Map<string, Promise<Connection | null>>();
const lastFailure = new Map<string, number>();
/** How long a machine that failed to connect is left alone. */
const RETRY_MS = 30_000;

/**
 * Bring up the forward for one machine, or return the live one.
 *
 * Memoised on the in-flight promise: two requests arriving together would
 * otherwise each spawn ssh and race for the same socket path.
 */
/**
 * When each machine last proved itself with a real request.
 *
 * A socket file is not a connection — a dead forward leaves one behind — so
 * liveness has to be proven. But proving it on every call meant a round trip
 * per machine per poll, so a good answer is trusted for a while.
 */
const provenAt = new Map<string, number>();
const PROVEN_MS = 20_000;

async function alive(connection: Connection): Promise<boolean> {
	if (!existsSync(connection.socketPath)) return false;
	const last = provenAt.get(connectionKey(connection.machine)) ?? 0;
	if (Date.now() - last < PROVEN_MS) return true;
	try {
		await connection.client.request('ping', {}, 4000);
		provenAt.set(connectionKey(connection.machine), Date.now());
		return true;
	} catch {
		provenAt.delete(connectionKey(connection.machine));
		return false;
	}
}

/**
 * Tell a control master to forget a forward, so it can be asked for again.
 *
 * Best effort by design: no master, no forward, or an ssh too old to know
 * `-O cancel` all mean there is nothing to undo, which is the same outcome.
 */
export function cancelForward(
	controlPath: string,
	socketPath: string,
	remote: string,
	target: string
): Promise<void> {
	return new Promise((done) => {
		if (!existsSync(controlPath)) return done();
		const child = spawn(
			'ssh',
			sshArgs(
				['-o', `ControlPath=${controlPath}`, '-O', 'cancel', '-L', `${socketPath}:${remote}`],
				target
			),
			{ stdio: 'ignore' }
		);
		// Never let a wedged master hold up the connect that follows it — and
		// kill the child rather than only stop waiting for it: every connect
		// attempt otherwise left one more hung ssh running.
		const stop = killOnTimeout(child, CANCEL_TIMEOUT_MS, done);
		const finish = () => {
			stop();
			done();
		};
		child.on('exit', finish);
		child.on('error', finish);
	});
}

const CANCEL_TIMEOUT_MS = 4_000;

/**
 * A machine herdr-core links: no forward to bring up, the local core relays
 * its terminals. Its client addresses them as `<name>/t7` and passes `on`.
 */
function coreConnection(
	machine: Machine & { core: NonNullable<Machine['core']> }
): Connection | null {
	if (!permitted(machine)) return null;
	const key = connectionKey(machine);
	const error =
		machine.core.state === 'connected'
			? null
			: `${machine.label} is ${machine.core.state} in herdr-core`;
	const existing = connections.get(key);
	if (existing) {
		existing.error = error;
		return error ? null : existing;
	}
	const connection: Connection = {
		machine,
		socketPath: machine.core.socket,
		client: new CoreClient(machine.core.socket, undefined, key, machine.id),
		error
	};
	connections.set(key, connection);
	return error ? null : connection;
}

async function connect(machine: Machine): Promise<Connection | null> {
	if (machine.core) return coreConnection({ ...machine, core: machine.core });
	const live = connections.get(connectionKey(machine));
	if (live && !live.error && (await alive(live))) return permitted(machine) ? live : null;

	const pending = starting.get(connectionKey(machine));
	if (pending) {
		const result = await pending;
		return permitted(machine) ? result : null;
	}

	// A machine that just failed is not retried on the next poll: the connect
	// itself costs an ssh timeout, which is the whole reason a down machine
	// made everything slow.
	const failedAt = lastFailure.get(connectionKey(machine)) ?? 0;
	if (Date.now() - failedAt < RETRY_MS) return null;

	const attempt = (async (): Promise<Connection | null> => {
		let dir: string;
		try {
			dir = runtimeDir();
		} catch (e) {
			// Recorded as this machine's error rather than thrown: a throw here
			// surfaced nowhere, because the tree's background refresh treats a
			// failed `activeConnections` as "no machines this time".
			const reason = `bordr's runtime directory is unusable: ${e instanceof Error ? e.message : String(e)}`;
			console.error(`bordr: machine ${machine.label} — ${reason}`);
			lastFailure.set(connectionKey(machine), Date.now());
			connections.set(connectionKey(machine), {
				machine,
				socketPath: '',
				client: new HerdrClient('', undefined, connectionKey(machine)),
				error: reason
			});
			return null;
		}
		const socketPath = join(dir, `${connectionKey(machine)}.sock`);
		const controlPath = join(dir, `${connectionKey(machine)}.ctl`);
		// A socket left by a dead forward refuses connections forever.
		rmSync(socketPath, { force: true });

		const home = await remoteHome(machine, controlPath);
		if (!home) {
			lastFailure.set(connectionKey(machine), Date.now());
			connections.set(connectionKey(machine), {
				machine,
				socketPath,
				client: new HerdrClient(socketPath, undefined, connectionKey(machine)),
				error: `could not reach ${machine.target} over ssh`
			});
			return null;
		}

		const remote = remoteSocketPath(home, machine);
		// Deleting the socket FILE is not enough while a control master is up.
		//
		// The master keeps its own register of forwards. Ask it for one it
		// already believes it has and it agrees instantly and does nothing:
		// ssh exits 0, no socket appears, and stderr is empty — so the only
		// symptom is every machine reading "no answer", with no reason
		// anywhere. `ControlPersist` outlives bordr, so the state that
		// causes it survives a restart and never clears itself.
		//
		// Cancelling first makes the request real again. Failing is the
		// normal case — usually there is no master — so it is ignored.
		await cancelForward(controlPath, socketPath, remote, machine.target);

		const child = spawn(
			'ssh',
			sshArgs(
				[
					'-o',
					'BatchMode=yes',
					'-o',
					'ConnectTimeout=8',
					'-o',
					'ServerAliveInterval=15',
					// Reuse one connection for the forward and any file reads.
					'-o',
					'ControlMaster=auto',
					'-o',
					`ControlPath=${controlPath}`,
					'-o',
					'ControlPersist=300',
					'-fnNT',
					'-L',
					`${socketPath}:${remote}`
				],
				machine.target
			),
			{ stdio: ['ignore', 'ignore', 'pipe'] }
		);

		let stderr = '';
		child.stderr?.on('data', (chunk) => (stderr += String(chunk)));

		const ready = await new Promise<boolean>((resolve) => {
			// -f backgrounds itself once the forward is up, so the child exits.
			child.on('exit', (code) => resolve(code === 0));
			child.on('error', () => resolve(false));
			setTimeout(() => resolve(existsSync(socketPath)), 12_000);
		});

		if (!ready || !existsSync(socketPath)) {
			lastFailure.set(connectionKey(machine), Date.now());
			connections.set(connectionKey(machine), {
				machine,
				socketPath,
				client: new HerdrClient(socketPath, undefined, connectionKey(machine)),
				error: stderr.trim().split('\n').pop() || 'ssh forward did not come up'
			});
			return null;
		}

		const connection: Connection = {
			machine,
			socketPath,
			client: new HerdrClient(socketPath, undefined, connectionKey(machine)),
			error: null
		};
		connections.set(connectionKey(machine), connection);
		lastFailure.delete(connectionKey(machine));
		provenAt.set(connectionKey(machine), Date.now());
		console.log(`bordr: machine ${machine.label} connected via ${machine.target}`);
		return connection;
	})();

	starting.set(connectionKey(machine), attempt);
	try {
		const result = await attempt;
		return permitted(machine) ? result : null;
	} finally {
		starting.delete(connectionKey(machine));
	}
}

/**
 * The remote socket path, ABSOLUTE.
 *
 * `ssh -L local.sock:remote.sock` does not expand `~` and does not resolve a
 * relative path — it opens the local end regardless and the channel then
 * fails, which arrives as ECONNRESET on the first request rather than as an
 * error from ssh. So the remote home is asked for once and cached.
 */
const homes = new Map<string, string>();

async function remoteHome(machine: Machine, controlPath: string): Promise<string | null> {
	const cached = homes.get(connectionKey(machine));
	if (cached) return cached;
	const home = await new Promise<string | null>((done) => {
		const child = spawn(
			'ssh',
			sshArgs(
				[
					'-o',
					'BatchMode=yes',
					'-o',
					'ConnectTimeout=8',
					'-o',
					'ControlMaster=auto',
					'-o',
					`ControlPath=${controlPath}`,
					'-o',
					'ControlPersist=300'
				],
				machine.target,
				['printf %s "$HOME"']
			),
			{ stdio: ['ignore', 'pipe', 'ignore'] }
		);
		let out = '';
		// Killed, not abandoned, for the same reason as `cancelForward`.
		const stop = killOnTimeout(child, 15_000, () => done(null));
		child.stdout.on('data', (chunk) => (out += String(chunk)));
		child.on('exit', (code) => {
			stop();
			done(code === 0 && out.startsWith('/') ? out.trim() : null);
		});
		child.on('error', () => {
			stop();
			done(null);
		});
	});
	if (home) homes.set(connectionKey(machine), home);
	return home;
}

function remoteSocketPath(home: string, machine: Machine): string {
	// herdr keeps one socket per session; a non-default session sits under
	// sessions/<name>/.
	return machine.session && machine.session !== 'default'
		? `${home}/.config/herdr/sessions/${machine.session}/herdr.sock`
		: `${home}/.config/herdr/herdr.sock`;
}

/** Every enabled machine that is currently reachable. */
export async function activeConnections(): Promise<Connection[]> {
	const machines = listMachines().filter((m) => m.enabled);
	const settled = await Promise.all(machines.map((m) => connect(m)));
	return settled.filter((c): c is Connection => c !== null);
}

/** The last known state of every enabled machine, connected or not. */
export function connectionStates(): Connection[] {
	return listMachines()
		.filter((m) => m.enabled)
		.map(
			(m) =>
				connections.get(connectionKey(m)) ?? {
					machine: m,
					socketPath: '',
					client: new HerdrClient('', undefined, connectionKey(m)),
					error: null
				}
		);
}

export type MachineState = 'connected' | 'connecting' | 'unreachable';

/**
 * What each enabled machine is actually doing.
 *
 * Reported rather than inferred from whether its panes are in the tree: the
 * tree is refreshed in the background, so a machine that is perfectly fine
 * looks absent for the first second or two after a cold start — which read
 * as "offline" in the sidebar.
 */
export function machineStates(): { machine: Machine; state: MachineState; error: string | null }[] {
	return listMachines()
		.filter((m) => m.enabled)
		.map((machine) => {
			const connection = connections.get(connectionKey(machine));
			if (connection && !connection.error) {
				return { machine, state: 'connected' as const, error: null };
			}
			if (starting.has(connectionKey(machine))) {
				return { machine, state: 'connecting' as const, error: null };
			}
			if (connection?.error) {
				return { machine, state: 'unreachable' as const, error: connection.error };
			}
			// Never attempted yet — the background refresh is about to.
			return { machine, state: 'connecting' as const, error: null };
		});
}

export function connectionFor(machineId: string): Connection | undefined {
	const machine = listMachines().find((m) => m.id === machineId && m.enabled);
	return machine ? connections.get(connectionKey(machine)) : undefined;
}

/**
 * The connection for a machine, opening it if this is the first time.
 *
 * Any route can be the first to touch a machine — a conversation opened from
 * a bookmark reaches one before the tree ever has — so connecting lazily here
 * beats requiring some other call to have warmed it.
 */
export async function ensureConnection(machineId: string): Promise<Connection | null> {
	let machine = listMachines().find((m) => m.id === machineId && m.enabled);
	// A cold start can reach a core machine before core's list has been read.
	if (!machine) {
		await refreshCoreMachines();
		machine = listMachines().find((m) => m.id === machineId && m.enabled);
	}
	if (!machine) return null;
	return connect(machine);
}

/**
 * Run a command on a machine and return its stdout.
 *
 * Rides the same ControlMaster the forward opened, so this is a channel on an
 * existing connection rather than a new SSH handshake.
 */
export function runOn(
	machine: Machine,
	command: string,
	limitBytes = 4 * 1024 * 1024
): Promise<string | null> {
	if (!permitted(machine)) return Promise.resolve(null);
	if (machine.core) return coreExec(machine, command, limitBytes);
	return new Promise((resolve) => {
		let dir: string;
		try {
			dir = runtimeDir();
		} catch (e) {
			// Logged, and the same "no answer" every other failure here gives.
			console.error(
				`bordr: machine ${machine.label} — bordr's runtime directory is unusable:`,
				e instanceof Error ? e.message : String(e)
			);
			resolve(null);
			return;
		}
		const child = spawn(
			'ssh',
			sshArgs(
				[
					'-o',
					'BatchMode=yes',
					'-o',
					'ConnectTimeout=8',
					'-o',
					'ControlMaster=auto',
					'-o',
					`ControlPath=${join(dir, `${connectionKey(machine)}.ctl`)}`,
					'-o',
					'ControlPersist=300'
				],
				machine.target,
				[command]
			),
			{ stdio: ['ignore', 'pipe', 'ignore'] }
		);
		const chunks: Buffer[] = [];
		let size = 0;
		child.stdout.on('data', (chunk: Buffer) => {
			size += chunk.length;
			// Bounded: a transcript on the far side can be tens of megabytes,
			// and the caller only ever wants a tail of it.
			if (size <= limitBytes) chunks.push(chunk);
		});
		child.on('exit', (code) => resolve(code === 0 ? Buffer.concat(chunks).toString('utf8') : null));
		child.on('error', () => resolve(null));
		setTimeout(() => {
			child.kill();
			resolve(null);
		}, 20_000);
	});
}

/**
 * `runOn` for a machine core links: `machine.exec` runs it there with that
 * machine's shell, as ssh would, without bordr holding a connection open.
 */
async function coreExec(
	machine: Machine,
	command: string,
	limitBytes: number
): Promise<string | null> {
	try {
		const result = await coreCall<{ code?: number | null; stdout?: string }>(
			machine.core!.socket,
			'machine.exec',
			{ on: machine.id, argv: ['sh', '-c', command], timeout: 20 },
			25_000
		);
		if (result.code !== 0) return null;
		const out = Buffer.from(result.stdout ?? '', 'base64');
		return out.subarray(0, limitBytes).toString('utf8');
	} catch {
		return null;
	}
}

/**
 * The tail of a harness transcript on a machine.
 *
 * The session id names a file whose project directory depends on the pane's
 * cwd, exactly as it does locally — so the far side does the search. `tail
 * -c` rather than `cat`: the window is what the parser wants and the file can
 * be enormous.
 */
/** Wrap for one pass through a POSIX shell, with no expansion at all. */
export function shellQuote(value: string): string {
	return `'${value.split("'").join(`'\\''`)}'`;
}

const REMOTE_SESSION_FILE =
	/^\/[^\0]*\/\.(?:codex\/sessions|omp\/agent\/sessions|pi\/agent\/sessions)\/[^\0]*\.jsonl$/;

/**
 * A script that finds a session's transcript on its machine and runs `read`
 * on it as "$f", or null for a harness whose files bordr cannot find there.
 */
function sessionFileScript(agent: string, sessionId: string, read: string): string | null {
	// Only the harnesses whose on-disk layout bordr knows.
	const globs: Record<string, string> = {
		claude: '"$HOME"/.claude/projects/*/"$ID".jsonl',
		codex:
			'"$HOME"/.codex/sessions/*/*/*/rollout-*-"$ID".jsonl "$HOME"/.codex/sessions/*/*/*/"$ID".jsonl'
	};
	// herdr-core names codex, omp and pi sessions by their file, found from the
	// agent's own process on that machine: only those session folders are read.
	const direct =
		agent !== 'claude' && REMOTE_SESSION_FILE.test(sessionId) && !sessionId.includes('/../');
	const glob = direct ? '"$ID"' : globs[agent];
	if (!glob) return null;

	// Single-quoted so a session id from herdr can never become shell syntax.
	const id = `'${sessionId.replace(/'/g, `'\\''`)}'`;
	return [
		`ID=${id}`,
		'shopt -s nullglob',
		`for f in ${glob}; do ${read}; exit 0; done`,
		'exit 1'
	].join('; ');
}

export async function remoteTranscriptTail(
	machine: Machine,
	agent: string,
	sessionId: string,
	bytes: number,
	head = false
): Promise<string | null> {
	const size = Math.min(64 * 1024 * 1024, Math.max(1, Math.floor(bytes)));
	const script = sessionFileScript(agent, sessionId, `${head ? 'head' : 'tail'} -c ${size} "$f"`);
	if (!script) return null;
	// Single-quoted, not JSON-quoted: ssh hands the command to the remote
	// user's shell, which expands a double-quoted "$ID" itself — leaving the
	// glob looking for `*/.jsonl` and matching nothing.
	return runOn(machine, `bash -lc ${shellQuote(script)}`, bytes + 65536);
}

/** How long a fetched picture is trusted before its file is looked at again. */
const IMAGE_CHECK_MS = 30_000;
/** How long a picture that could not be read waits before it is tried again. */
const IMAGE_RETRY_MS = 60_000;
/** Bytes of fetched pictures kept, oldest dropped first. */
const IMAGE_CACHE_BYTES = 32 * 1024 * 1024;
/**
 * Bytes of pictures one call may send, before base64 adds a third. Core returns
 * only the first 8 MB a command writes and `runOn` gives ssh 20 s, and a reply
 * cut short loses every picture in it. Must stay above the most one picture may
 * be (`MAX_INLINE_BYTES` in sent-files.ts), or a picture that size would never have room.
 */
const IMAGE_CALL_BYTES = 3_000_000;
/**
 * How long a conversation waits for its pictures before it is shown without
 * them. One file on cold or network storage can hold a call for most of the
 * 20 s `runOn` allows, and the text must not wait on that: the page polls every
 * 2 s, so a picture that comes later shows on a later poll.
 */
const IMAGE_WAIT_MS = 1_500;

/**
 * What one picture on another machine came to: `src` null when it could not be
 * shown, `due` when it is next looked at.
 */
type CachedImage = { due: number; sig: string; src: string | null; bytes: number };
const imageCache = new Map<string, CachedImage>();
let imageCacheBytes = 0;
/** The picture call running on each machine: one at most, so polls never pile up behind it. */
const imageCalls = new Map<string, Promise<void>>();

/** Clears the picture cache and forgets running calls; for tests. */
export function resetRemoteImageCache(): void {
	imageCache.clear();
	imageCalls.clear();
	imageCacheBytes = 0;
}

function remember(key: string, entry: CachedImage): void {
	const old = imageCache.get(key);
	if (old) {
		imageCache.delete(key);
		imageCacheBytes -= old.bytes;
	}
	imageCache.set(key, entry);
	imageCacheBytes += entry.bytes;
	for (const [k, v] of imageCache) {
		if (imageCacheBytes <= IMAGE_CACHE_BYTES || k === key) break;
		imageCache.delete(k);
		imageCacheBytes -= v.bytes;
	}
}

/**
 * Every line the far side means for bordr starts with this, so whatever a
 * login profile prints is ignored rather than read as a picture.
 */
const MARK = '@@bordr';

/**
 * A file's fingerprint, size first as both ends read it. The modified time has
 * its fraction and the inode is there because a screenshot of a fixed size can
 * be written over within one second. No spaces: the reply is split on them.
 */
const IMAGE_SIG = '%s:%.Y:%i';

/**
 * The far side: for each `path sig` pair, resolve links, check the REAL file
 * (named `*.ext`, not hidden, a regular file, within `$MAX`), and print one
 * marked line: `-` when it cannot be shown, `= sig` when it is unchanged since
 * `sig`, `~` when this call has no room left for it, or `+ sig ext base64` with
 * its bytes. `cygpath` turns a Windows `D:\…` into Git Bash's `/d/…`; elsewhere
 * the path is used as it is.
 *
 * shortcut: GNU `realpath -e`, `stat -c` and `base64 -w0`, so Linux and Git
 * Bash only; a macOS machine gets no pictures. Upgrade with a BSD branch if one
 * joins the fleet.
 */
const IMAGE_SCRIPT = [
	// The bare `echo` ends anything a login profile printed without a newline,
	// which would otherwise hide the first picture's line, and so the whole batch.
	`echo; MAX=$1; LEFT=${IMAGE_CALL_BYTES}; shift`,
	'while [ $# -gt 1 ]; do',
	'P=$1; K=$2; shift 2',
	'command -v cygpath >/dev/null 2>&1 && P=$(cygpath -u -- "$P")',
	`R=$(realpath -e -- "$P" 2>/dev/null) || { echo "${MARK} -"; continue; }`,
	'N=${R##*/}',
	'E=$(printf %s "${N##*.}" | tr A-Z a-z)',
	// An image name only, so a link `x.png` to any other file never leaves its machine.
	`case "$N.$E" in .*) echo "${MARK} -"; continue;; *.*.png|*.*.jpg|*.*.jpeg|*.*.gif|*.*.webp|*.*.svg) ;; *) echo "${MARK} -"; continue;; esac`,
	`[ -f "$R" ] || { echo "${MARK} -"; continue; }`,
	// Read the file that was checked: opened once, and where /proc can say
	// what was opened, that must still be the checked path, not a link swapped in.
	`exec 3<"$R" || { echo "${MARK} -"; continue; }`,
	'T=$(realpath -e /proc/self/fd/3 2>/dev/null) || T=$R',
	`[ "$T" = "$R" ] || { exec 3<&-; echo "${MARK} -"; continue; }`,
	// Sized once open, so the size is of what will be sent.
	`S=$(stat -L -c ${IMAGE_SIG} /proc/self/fd/3 2>/dev/null) || S=$(stat -c ${IMAGE_SIG} -- "$R")`,
	`[ "\${S%%:*}" -le "$MAX" ] || { exec 3<&-; echo "${MARK} -"; continue; }`,
	`if [ "$S" = "$K" ]; then echo "${MARK} = $S"`,
	`elif [ "\${S%%:*}" -gt "$LEFT" ]; then echo "${MARK} ~"`,
	// One byte more than was sized: enough for the size check here to notice a
	// file still being written, without sending all it has grown to.
	`else LEFT=$((LEFT - \${S%%:*})); echo "${MARK} + $S \${N##*.} $(head -c $((\${S%%:*} + 1)) <&3 | base64 -w0)"; fi`,
	'exec 3<&-',
	'done'
].join('\n');

const imageKey = (machine: Machine, path: string) => `${connectionKey(machine)}\0${path}`;

/** Asks a machine for `stale` in one call and caches what comes back. Never rejects. */
async function fetchImages(machine: Machine, stale: string[], max: number): Promise<void> {
	const args = [
		String(max),
		...stale.flatMap((p) => [p, imageCache.get(imageKey(machine, p))?.sig || '-'])
	];
	let out: string | null = null;
	try {
		out = await runOn(
			machine,
			`bash -lc ${shellQuote(IMAGE_SCRIPT)} bordr ${args.map(shellQuote).join(' ')}`,
			stale.length * (Math.ceil((max * 4) / 3) + 256) + 4096
		);
	} catch (e) {
		// Logged, then treated as no answer. Whoever asked may have stopped
		// waiting, so there is nobody left to throw to.
		console.error(
			`bordr: machine ${machine.label} — could not ask for pictures:`,
			e instanceof Error ? e.message : String(e)
		);
	}
	// From the answer, not the call: a machine that takes 20 s to fail would
	// otherwise have used up a third of its wait already.
	const checkDue = Date.now() + IMAGE_CHECK_MS;
	const retryDue = Date.now() + IMAGE_RETRY_MS;
	const lines = (out ?? '')
		.split('\n')
		.filter((line) => line.startsWith(`${MARK} `))
		.map((line) => line.slice(MARK.length + 1));
	// No answer at all (a dropped connection): keep what was known.
	if (out !== null && lines.length === stale.length) {
		stale.forEach((path, i) => {
			const [kind, sig = '', ext = '', data = ''] = lines[i].trim().split(' ');
			// No room this time. What is cached, if anything, stays as it was and
			// so still due, and the next poll asks for this one again.
			if (kind === '~') return;
			const key = imageKey(machine, path);
			const old = imageCache.get(key);
			if (kind === '=' && old?.src) return remember(key, { ...old, due: checkDue });
			// The real file's extension decides, as locally: a link named
			// `x.png` to anything else is refused.
			const media = kind === '+' ? imageType(ext) : undefined;
			// The bytes that came must be the bytes that were sized: a file still
			// being written, or a reply cut short, is not a picture yet.
			const size = Number(sig.split(':')[0]);
			// Whole groups of four only: a string short of its last `=` can still
			// come to the right size, and no browser draws it.
			const got =
				data.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(data)
					? (data.length * 3) / 4 - (data.match(/=*$/)?.[0].length ?? 0)
					: -1;
			const src = media && got === size && size <= max ? `data:${media};base64,${data}` : null;
			const bytes = src ? size : 0;
			remember(key, { due: src ? checkDue : retryDue, sig: src ? sig : '-', src, bytes });
		});
	} else {
		// No usable answer: wait out the retry time, or every poll would ask
		// for every picture again and hold the transcript while it does.
		for (const path of stale) {
			const key = imageKey(machine, path);
			remember(key, { sig: '-', src: null, bytes: 0, ...imageCache.get(key), due: retryDue });
		}
	}
}

/**
 * Pictures an agent sent on another machine, as `data:` URLs by path; a path
 * missing from the map could not be shown, or has not arrived yet.
 *
 * Read over the same connection as the transcript, in ONE ssh call for every
 * path that needs looking at: the page polls every few seconds and a pane can
 * hold a dozen pictures. A call sends only so much, so a large batch arrives
 * over several polls, in the order asked for. Each file's size and modified
 * time come back with it, so an unchanged file is not sent again, and one
 * written over under the same name (a screenshot tool's fixed name) is. A
 * fetched picture is trusted for 30 s, a failure for a minute.
 *
 * Waits only `IMAGE_WAIT_MS`, then answers with what is cached and leaves the
 * call to finish for a later poll.
 */
export async function remoteImages(
	machine: Machine,
	paths: string[],
	maxEach: number
): Promise<Map<string, { src: string; bytes: number }>> {
	const now = Date.now();
	const max = Math.floor(maxEach);
	const stale = paths.filter((path) => {
		const hit = imageCache.get(imageKey(machine, path));
		return !hit || now > hit.due;
	});
	if (stale.length) {
		const machineKey = connectionKey(machine);
		let call = imageCalls.get(machineKey);
		if (!call) {
			const started = fetchImages(machine, stale, max).finally(() => {
				// Only its own entry: a reset may have let another call start.
				if (imageCalls.get(machineKey) === started) imageCalls.delete(machineKey);
			});
			imageCalls.set(machineKey, started);
			call = started;
		}
		let timer: ReturnType<typeof setTimeout> | undefined;
		const waited = new Promise<void>((resolve) => {
			timer = setTimeout(resolve, IMAGE_WAIT_MS);
		});
		await Promise.race([call, waited]);
		clearTimeout(timer);
	}
	const found = new Map<string, { src: string; bytes: number }>();
	for (const path of paths) {
		const hit = imageCache.get(imageKey(machine, path));
		if (hit?.src && hit.bytes <= max) found.set(path, { src: hit.src, bytes: hit.bytes });
	}
	return found;
}

/**
 * `readQuestionLines` on the transcript's own machine: the filtering happens
 * there, so a few kilobytes cross the network rather than 64 MB. The last
 * `tail -c` keeps the newest lines, as the reader here does; `runOn` would
 * keep the oldest.
 */
export async function remoteQuestionLines(
	machine: Machine,
	agent: string,
	sessionId: string
): Promise<string | null> {
	const script = sessionFileScript(
		agent,
		sessionId,
		`tail -c ${MAX_TAIL_BYTES} "$f" | grep -E ${shellQuote(QUESTION_LINE_PATTERN)} | tail -c ${QUESTION_LINES_BYTES}`
	);
	if (!script) return null;
	return runOn(machine, `bash -lc ${shellQuote(script)}`, QUESTION_LINES_BYTES + 65536);
}
