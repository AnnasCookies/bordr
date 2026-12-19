import { error } from '@sveltejs/kit';
import { HerdrRequestError } from '#lib/server/herdr/client.js';
import { coreCall } from '#lib/server/herdr/core-wire.js';
import type { Machine } from '#lib/server/herdr/machines.js';

// The folder travels in the environment. Keep it out of both shell scripts.
export const POSIX_FOLDER = `
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) exit 42;; esac
CDPATH= cd -P -- "$HOME" || exit 1
home=$PWD
case "$BORDR_START_FOLDER" in
  ""|"~") folder=$home;;
  "~/"*) folder=$home/\${BORDR_START_FOLDER#??};;
  /*) folder=$BORDR_START_FOLDER;;
  *) folder=$home/$BORDR_START_FOLDER;;
esac
CDPATH= cd -P -- "$folder" || exit 40
printf '%s\\0%s' "$home" "$PWD"
`;

// PowerShell's Resolve-Path leaves junctions and symbolic links in the path.
// Ask Windows for the final path of an open directory handle instead.
const WINDOWS_FOLDER = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class BordrFolder {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(
        string path, uint access, uint share, IntPtr security, uint mode, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandle(
        SafeFileHandle handle, StringBuilder path, uint size, uint flags);

    public static string FinalPath(string path) {
        using (var handle = CreateFile(path, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
            if (handle.IsInvalid) throw new Win32Exception();
            var output = new StringBuilder(32768);
            uint length = GetFinalPathNameByHandle(handle, output, (uint) output.Capacity, 0);
            if (length == 0 || length >= output.Capacity) throw new Win32Exception();
            return output.ToString();
        }
    }
}
'@
$homePath = [Environment]::GetFolderPath('UserProfile')
$homeReal = [BordrFolder]::FinalPath($homePath)
$folder = $env:BORDR_START_FOLDER
try {
    if (!$folder -or $folder -eq '~') {
        $folder = $homePath
    } elseif ($folder -match '^~[\\/]') {
        $folder = [IO.Path]::Combine($homePath, $folder.Substring(2))
    } elseif (![IO.Path]::IsPathRooted($folder)) {
        $folder = [IO.Path]::Combine($homePath, $folder)
    }
    if ($folder -match '^[\\/]{2}' -or $folder -match '^[a-zA-Z]:[^\\/]') { exit 40 }
    $folder = [IO.Path]::GetFullPath($folder)
    if (![IO.Directory]::Exists($folder)) { exit 40 }
    $real = [BordrFolder]::FinalPath($folder)
} catch { exit 40 }
[Console]::Write($homeReal + [char]0 + $real)
`;

interface ExecResult {
	code: number | null;
	stdout: string;
	timed_out?: boolean;
	truncated?: boolean;
}

export async function remoteFolder(
	machine: Machine & { core: NonNullable<Machine['core']> },
	typed: string
): Promise<string> {
	const exec = (argv: string[]) =>
		coreCall<ExecResult>(
			machine.core.socket,
			'machine.exec',
			{ on: machine.id, argv, env: { BORDR_START_FOLDER: typed }, timeout: 15 },
			20_000
		);

	let result: ExecResult;
	try {
		result = await exec(['sh', '-c', POSIX_FOLDER]);
	} catch (cause) {
		if (!(cause instanceof HerdrRequestError) || cause.code !== 'spawn_failed') throw cause;
		// Native Windows may have no POSIX shell.
		result = { code: 42, stdout: '' };
	}
	if (result.code === 42) {
		result = await exec([
			'powershell.exe',
			'-NoProfile',
			'-NonInteractive',
			'-EncodedCommand',
			Buffer.from(WINDOWS_FOLDER, 'utf16le').toString('base64')
		]);
	}
	if (result.timed_out || result.truncated) throw error(503, 'Remote folder check did not finish');
	if (result.code === 40) throw error(400, `Folder does not exist on ${machine.label}`);
	if (result.code !== 0) throw error(503, `Could not check the folder on ${machine.label}`);

	const output = new TextDecoder('utf-8', { fatal: true }).decode(
		Buffer.from(result.stdout, 'base64')
	);
	const [home, folder, extra] = output.split('\0');
	const root = home.startsWith('/') ? '/' : home.startsWith('\\\\?\\') ? '\\' : '';
	if (
		!root ||
		// A home of `/` would make the whole disk "inside home".
		home === root ||
		!folder ||
		extra !== undefined ||
		!folder.startsWith(root === '/' ? '/' : '\\\\?\\')
	) {
		throw error(503, `Could not read the checked folder on ${machine.label}`);
	}
	if (folder !== home && !folder.startsWith(home.endsWith(root) ? home : home + root)) {
		throw error(400, `Folder must be inside your home directory on ${machine.label}`);
	}
	// Windows' final path is `\\?\C:\…`; plenty of tools, cmd.exe among them, refuse that form.
	return folder.replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, '');
}
