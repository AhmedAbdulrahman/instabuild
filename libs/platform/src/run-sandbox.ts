/**
 * Optional per-Run sandbox (ADR 0006).
 *
 * When the "Sandbox agent runs" setting is on, an agent may write only inside its Feature's
 * Worktree, the OS temp dir and the tool caches it needs. Reads stay unrestricted.
 *
 * Mechanisms:
 * - Claude: the Claude Agent SDK's own `sandbox` option (Seatbelt on macOS, bubblewrap on Linux)
 *   for shell commands, plus a write guard for the file tools (see `isWriteAllowed`).
 * - Other CLI providers on macOS: the spawned process is wrapped with `sandbox-exec` and a
 *   generated Seatbelt profile (see `wrapCommandWithSandboxExec`).
 * - Anything else is unsupported: the Run must fail to start, never run unsandboxed.
 */

import { spawnSync } from 'child_process';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';

export const SANDBOX_EXEC_PATH = '/usr/bin/sandbox-exec';

/** Settings needed to apply a sandbox to one Run. */
export interface RunSandbox {
  /** Absolute directories (and files) the agent may write to. */
  writableRoots: string[];
}

export type RunSandboxMechanism = 'sdk-sandbox' | 'sandbox-exec' | 'none-needed';

export type RunSandboxSupport =
  | { supported: true; mechanism: RunSandboxMechanism }
  | { supported: false; reason: string };

/** Home-relative directories that tools and agent CLIs need to write to. */
const HOME_WRITABLE_PATHS = [
  '.npm',
  '.cache',
  '.config',
  '.local/share',
  '.local/state',
  '.pnpm-store',
  '.yarn',
  '.bun',
  '.node-gyp',
  '.claude',
  '.claude.json',
  '.claude.json.lock',
  '.codex',
  '.gemini',
  '.cursor',
  '.copilot',
  '.opencode',
  '.instabuild',
  'Library/Caches',
  'Library/Logs',
  'Library/pnpm',
];

/** System paths that are always writable (device nodes and temp locations). */
const SYSTEM_WRITABLE_PATHS = [
  '/dev',
  '/tmp',
  '/private/tmp',
  '/private/var/folders',
  '/var/folders',
];

function tryRealpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * Compute the directories a sandboxed Run may write to.
 *
 * @param worktreePath - The Feature's Worktree
 * @param extra - More writable paths, e.g. the Project's `.git` directory (a Worktree's git
 *   metadata lives there, so commits need to write to it)
 */
export function getRunSandboxWritableRoots(
  worktreePath: string,
  extra: string[] = [],
  env: { homedir?: string; tmpdir?: string } = {}
): string[] {
  const home = env.homedir ?? os.homedir();
  const tmp = env.tmpdir ?? os.tmpdir();
  const roots = new Set<string>();
  const add = (p: string) => {
    if (!path.isAbsolute(p)) return;
    roots.add(path.resolve(p));
    roots.add(tryRealpath(path.resolve(p)));
  };
  add(worktreePath);
  for (const p of extra) add(p);
  add(tmp);
  for (const p of SYSTEM_WRITABLE_PATHS) add(p);
  for (const rel of HOME_WRITABLE_PATHS) add(path.join(home, rel));
  return [...roots];
}

/** True when `target` is inside (or equal to) one of the writable roots. */
export function isWriteAllowed(target: string, writableRoots: string[]): boolean {
  if (!path.isAbsolute(target)) return false;
  const resolved = path.resolve(target);
  const candidates = [resolved, tryRealpathOfExistingParent(resolved)];
  return candidates.every((candidate) =>
    writableRoots.some((root) =>
      [root, tryRealpath(root)].some((r) => {
        const rel = path.relative(r, candidate);
        return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
      })
    )
  );
}

/** Resolve symlinks of the nearest existing ancestor, so a symlink cannot escape a root. */
function tryRealpathOfExistingParent(p: string): string {
  let current = p;
  const tail: string[] = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) return p;
    tail.unshift(path.basename(current));
    current = parent;
  }
  return path.join(tryRealpath(current), ...tail);
}

function escapeSeatbeltString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Generate a macOS Seatbelt profile that allows everything except file writes outside the
 * given roots. Reads, process execution and network stay unrestricted.
 */
export function generateSeatbeltProfile(writableRoots: string[]): string {
  const rules = writableRoots
    .map((root) => `  (subpath "${escapeSeatbeltString(root)}")`)
    .join('\n');
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    '(allow file-write*',
    rules,
    '  (literal "/dev/null")',
    '  (regex #"^/dev/(tty|ttys[0-9]+|pty[a-z0-9]+|fd/[0-9]+)$"))',
    '',
  ].join('\n');
}

/** Wrap a command so it runs under `sandbox-exec` with a generated profile. */
export function wrapCommandWithSandboxExec(
  command: string,
  args: string[],
  sandbox: RunSandbox
): { command: string; args: string[] } {
  return {
    command: SANDBOX_EXEC_PATH,
    args: ['-p', generateSeatbeltProfile(sandbox.writableRoots), command, ...args],
  };
}

function defaultCommandExists(command: string): boolean {
  if (command.startsWith('/')) return fs.existsSync(command);
  const result = spawnSync(process.platform === 'win32' ? 'where' : 'which', [command], {
    stdio: 'ignore',
  });
  return result.status === 0;
}

export interface CheckRunSandboxOptions {
  platform?: NodeJS.Platform;
  commandExists?: (command: string) => boolean;
}

/**
 * Can a Run of this provider be sandboxed on this machine? Provider names are the ones
 * returned by each provider's `getName()`.
 */
export function checkRunSandboxSupport(
  provider: string,
  options: CheckRunSandboxOptions = {}
): RunSandboxSupport {
  const platform = options.platform ?? process.platform;
  const commandExists = options.commandExists ?? defaultCommandExists;

  switch (provider) {
    case 'mock':
      return { supported: true, mechanism: 'none-needed' };
    case 'claude': {
      if (platform === 'darwin') return { supported: true, mechanism: 'sdk-sandbox' };
      if (platform === 'linux') {
        if (commandExists('bwrap') && commandExists('socat')) {
          return { supported: true, mechanism: 'sdk-sandbox' };
        }
        return {
          supported: false,
          reason:
            'Sandboxing Claude Runs on Linux needs bubblewrap (bwrap) and socat installed. Install them or turn off "Sandbox agent runs".',
        };
      }
      return {
        supported: false,
        reason: `Sandboxing Claude Runs is not supported on ${platform}. Turn off "Sandbox agent runs" to continue.`,
      };
    }
    case 'codex':
    case 'cursor':
    case 'gemini':
    case 'opencode': {
      if (platform === 'darwin' && commandExists(SANDBOX_EXEC_PATH)) {
        return { supported: true, mechanism: 'sandbox-exec' };
      }
      return {
        supported: false,
        reason: `Sandboxing ${provider} Runs needs macOS with sandbox-exec. Use a Claude model or turn off "Sandbox agent runs".`,
      };
    }
    default:
      return {
        supported: false,
        reason: `Sandboxing is not supported for the ${provider} provider. Use a Claude model or turn off "Sandbox agent runs".`,
      };
  }
}

/** Throw a clear error when a requested sandbox cannot be provided. */
export function assertRunSandboxSupported(
  provider: string,
  options: CheckRunSandboxOptions = {}
): RunSandboxMechanism {
  const support = checkRunSandboxSupport(provider, options);
  if (!support.supported) {
    throw new Error(`Cannot start this Run: ${support.reason}`);
  }
  return support.mechanism;
}

/** Throw unless a spawned CLI process can be wrapped with `sandbox-exec` here. */
export function assertCanWrapWithSandboxExec(options: CheckRunSandboxOptions = {}): void {
  // Every sandbox-exec provider shares the same requirement, so any of them stands in.
  assertRunSandboxSupported('gemini', options);
}
