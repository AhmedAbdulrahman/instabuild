/**
 * Process guard: stops agent shell commands from killing Instabuild itself.
 *
 * Agents run shell commands on the same machine (and as the same user) as the
 * Instabuild server and UI. A "clean up stale servers" step such as
 * `pkill -f vite`, `killall node` or `lsof -ti:3007 | xargs kill` matches
 * Instabuild's own processes and takes the app down mid-Run (issue #15).
 *
 * The guard inspects a shell command before it runs:
 *   1. `findKillTargets()` statically finds what the command would signal
 *      (pkill/pgrep patterns, killall names, kill PIDs/process groups,
 *      ports via lsof/fuser/kill-port).
 *   2. `snapshotProcesses()` reads the live process table.
 *   3. `evaluateKillTargets()` blocks the command if any target resolves to a
 *      protected process.
 *
 * Protected processes are everything Instabuild is made of: the server, its
 * ancestors (tsx watcher, npm, the launcher, Electron main) and their other
 * descendants (the Vite UI dev server, Electron renderer/helpers), but NOT the
 * server's own descendants. Agents run as descendants of the server, so
 * processes an agent started (its dev server, test runners) stay killable.
 * Orphaned processes (re-parented to init/launchd) are not protected either.
 *
 * Commands that don't mention a kill-family command skip the process
 * snapshot entirely, so the guard costs nothing for normal commands.
 */

import { execFile } from 'child_process';
import path from 'path';
import { createLogger } from '@instabuild/utils';
import { readEnv } from '@instabuild/platform';

const logger = createLogger('ProcessGuard');

// ============================================================================
// Types
// ============================================================================

export type KillTarget =
  /** pkill / pgrep-style pattern (regex) */
  | {
      kind: 'pattern';
      pattern: string;
      /** Match against the full command line (-f) instead of the process name */
      fullCommandLine: boolean;
      ignoreCase: boolean;
      exact: boolean;
      source: string;
    }
  /** killall / pidof-style exact process name */
  | { kind: 'name'; name: string; ignoreCase: boolean; source: string }
  /** Literal PID */
  | { kind: 'pid'; pid: number; source: string }
  /** Process group (kill -- -PGID, kill 0) */
  | { kind: 'pgid'; pgid: number; source: string }
  /** kill -1: every process the user owns */
  | { kind: 'all'; source: string }
  /** Whatever listens on a TCP port (lsof -ti:PORT | xargs kill, fuser -k PORT/tcp) */
  | { kind: 'port'; port: number; source: string };

type PatternTarget = Extract<KillTarget, { kind: 'pattern' }>;

export interface ProcessInfo {
  pid: number;
  ppid: number;
  pgid: number;
  /** Executable name (basename of ps `comm`) */
  name: string;
  /** Full command line */
  args: string;
}

export interface ProcessSnapshot {
  processes: ProcessInfo[];
  /** PIDs that belong to Instabuild and must not be signalled */
  protectedPids: Set<number>;
  /** Returns PIDs listening on a TCP port (empty if unknown) */
  listenersOnPort: (port: number) => Promise<number[]>;
}

export interface GuardVerdict {
  allowed: boolean;
  /** Explanation for the agent when blocked */
  reason?: string;
}

// ============================================================================
// Shell parsing
// ============================================================================

interface Word {
  text: string;
  /** Inner command strings of $(...) / `...` substitutions inside this word */
  substitutions: string[];
}

type SimpleCommand = Word[];
type Pipeline = SimpleCommand[];

/** Cheap pre-filter: only commands mentioning one of these need analysis. */
const KILL_KEYWORD_RE = /\b(?:p?kill(?:all)?|fuser|kill-port)\b/;

/**
 * Read a balanced `$( ... )` body starting right after `$(`.
 * Returns the inner text and the index just past the closing paren.
 */
function readSubstitution(input: string, start: number): { inner: string; end: number } {
  let depth = 1;
  let i = start;
  while (i < input.length) {
    const c = input[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === "'") {
      const close = input.indexOf("'", i + 1);
      i = close === -1 ? input.length : close + 1;
      continue;
    }
    if (c === '"') {
      i++;
      while (i < input.length && input[i] !== '"') {
        if (input[i] === '\\') i++;
        i++;
      }
      i++;
      continue;
    }
    if (c === '(') depth++;
    if (c === ')') {
      depth--;
      if (depth === 0) return { inner: input.slice(start, i), end: i + 1 };
    }
    i++;
  }
  return { inner: input.slice(start), end: input.length };
}

/**
 * Minimal POSIX-shell tokenizer: splits a command string into pipelines of
 * simple commands, handling quotes, escapes, comments, redirections and
 * command substitutions. It is deliberately forgiving: anything it does not
 * understand becomes plain word text.
 */
export function parseShell(input: string): Pipeline[] {
  const pipelines: Pipeline[] = [];
  let pipeline: Pipeline = [];
  let command: SimpleCommand = [];
  let word = null as Word | null;
  let discardNextWord = false;

  const flushWord = () => {
    if (word === null) return;
    if (discardNextWord) discardNextWord = false;
    else command.push(word);
    word = null;
  };
  const endCommand = () => {
    flushWord();
    if (command.length > 0) pipeline.push(command);
    command = [];
  };
  const endPipeline = () => {
    endCommand();
    if (pipeline.length > 0) pipelines.push(pipeline);
    pipeline = [];
  };
  const cur = (): Word => {
    if (word === null) word = { text: '', substitutions: [] };
    return word;
  };
  const readBacktick = (from: number): number => {
    const close = input.indexOf('`', from + 1);
    const end = close === -1 ? input.length : close;
    cur().substitutions.push(input.slice(from + 1, end));
    return end + 1;
  };

  let i = 0;
  while (i < input.length) {
    const c = input[i];
    const next = input[i + 1];

    if (c === ' ' || c === '\t') {
      flushWord();
      i++;
    } else if (c === '\n' || c === ';') {
      endPipeline();
      i++;
    } else if (c === '&') {
      if (next === '>') {
        // &> / &>> redirection
        flushWord();
        i += input[i + 2] === '>' ? 3 : 2;
        discardNextWord = true;
      } else {
        endPipeline();
        i += next === '&' ? 2 : 1;
      }
    } else if (c === '|') {
      if (next === '|') {
        endPipeline();
        i += 2;
      } else {
        endCommand();
        i += next === '&' ? 2 : 1;
      }
    } else if (c === '(' || c === ')') {
      endPipeline();
      i++;
    } else if ((c === '{' || c === '}') && word === null && /^[\s;]?$/.test(next ?? '')) {
      endPipeline();
      i++;
    } else if (c === '#' && word === null) {
      const nl = input.indexOf('\n', i);
      i = nl === -1 ? input.length : nl;
    } else if (c === '<' || c === '>') {
      // Redirection: drop an fd prefix like `2` and the target word
      if (word !== null && /^\d*$/.test(word.text) && word.substitutions.length === 0) {
        word = null;
      }
      flushWord();
      i++;
      while (input[i] === '>' || input[i] === '<' || input[i] === '|') i++;
      if (input[i] === '&') {
        // >&2, >&- : fd duplication, no target word
        i++;
        while (/[\d-]/.test(input[i] ?? '')) i++;
      } else {
        discardNextWord = true;
      }
    } else if (c === '\\') {
      if (next !== undefined && next !== '\n') cur().text += next;
      i += 2;
    } else if (c === "'") {
      const close = input.indexOf("'", i + 1);
      const end = close === -1 ? input.length : close;
      cur().text += input.slice(i + 1, end);
      i = end + 1;
    } else if (c === '"') {
      const w = cur();
      i++;
      while (i < input.length && input[i] !== '"') {
        if (input[i] === '\\' && i + 1 < input.length) {
          w.text += input[i + 1];
          i += 2;
        } else if (input[i] === '$' && input[i + 1] === '(' && input[i + 2] !== '(') {
          const { inner, end } = readSubstitution(input, i + 2);
          w.substitutions.push(inner);
          i = end;
        } else if (input[i] === '`') {
          i = readBacktick(i);
        } else {
          w.text += input[i];
          i++;
        }
      }
      i++;
    } else if (c === '$' && next === '(' && input[i + 2] !== '(') {
      const { inner, end } = readSubstitution(input, i + 2);
      cur().substitutions.push(inner);
      i = end;
    } else if (c === '`') {
      i = readBacktick(i);
    } else {
      cur().text += c;
      i++;
    }
  }
  endPipeline();
  return pipelines;
}

// ============================================================================
// Kill target extraction
// ============================================================================

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** Wrapper commands that run their arguments as a command. Value = options that take an argument. */
const WRAPPERS: Record<string, Set<string>> = {
  sudo: new Set(['-u', '-g', '-C', '-h', '-p', '-U', '-r', '-t', '-D']),
  doas: new Set(['-u', '-C']),
  command: new Set(),
  builtin: new Set(),
  exec: new Set(['-a']),
  nohup: new Set(),
  nice: new Set(['-n']),
  time: new Set(['-o', '-f']),
  setsid: new Set(),
  stdbuf: new Set(['-i', '-o', '-e']),
  caffeinate: new Set(['-t', '-w']),
  env: new Set(['-u', '-C', '-S']),
  npx: new Set(['-p', '--package', '-c', '--call']),
  bunx: new Set(['-p', '--package']),
};

const XARGS_ARG_OPTIONS = new Set([
  '-I',
  '-n',
  '-L',
  '-P',
  '-d',
  '-E',
  '-s',
  '-a',
  '-J',
  '-R',
  '-S',
]);

const PGREP_ARG_OPTIONS = new Set([
  '-u',
  '-U',
  '-G',
  '-g',
  '-P',
  '-t',
  '-F',
  '-s',
  '-J',
  '-T',
  '-d',
  '--signal',
  '--ns',
  '--nslist',
  '--parent',
  '--pgroup',
  '--session',
  '--terminal',
  '--euid',
  '--uid',
  '--group',
  '--pidfile',
  '--delimiter',
]);

const KILLALL_ARG_OPTIONS = new Set([
  '-s',
  '-u',
  '-t',
  '-c',
  '-y',
  '-o',
  '-n',
  '--signal',
  '--user',
]);

/** Skip leading `-x` style options, consuming an argument for options in argOptions. */
function skipOptions(words: Word[], argOptions: Set<string>): Word[] {
  let i = 0;
  while (i < words.length) {
    const t = words[i].text;
    if (t === '--') return words.slice(i + 1);
    if (!t.startsWith('-') || t === '-') break;
    i += argOptions.has(t) ? 2 : 1;
  }
  return words.slice(i);
}

interface UnwrappedCommand {
  words: Word[];
  /** Arguments arrive on stdin via xargs */
  viaXargs: boolean;
}

/** Strip env assignments and wrappers (sudo, nohup, xargs, npx, ...) off a command. */
function unwrap(words: Word[]): UnwrappedCommand {
  let rest = words;
  let viaXargs = false;
  while (rest.length > 0) {
    const head = rest[0].text;
    if (ENV_ASSIGNMENT_RE.test(head)) {
      rest = rest.slice(1);
      continue;
    }
    const name = path.posix.basename(head);
    if (name === 'xargs') {
      viaXargs = true;
      rest = skipOptions(rest.slice(1), XARGS_ARG_OPTIONS);
      continue;
    }
    if (name === 'timeout' || name === 'gtimeout') {
      rest = skipOptions(rest.slice(1), new Set(['-s', '-k', '--signal', '--kill-after']));
      rest = rest.slice(1); // duration
      continue;
    }
    if (
      (name === 'pnpm' || name === 'yarn') &&
      (rest[1]?.text === 'dlx' || rest[1]?.text === 'exec')
    ) {
      rest = skipOptions(rest.slice(2), new Set());
      continue;
    }
    const argOptions = WRAPPERS[name];
    if (!argOptions) break;
    rest = skipOptions(rest.slice(1), argOptions);
    if (name === 'env') {
      while (rest.length > 0 && ENV_ASSIGNMENT_RE.test(rest[0].text)) rest = rest.slice(1);
    }
  }
  return { words: rest, viaXargs };
}

function parsePgrepLike(args: Word[], source: string): KillTarget[] {
  let fullCommandLine = false;
  let ignoreCase = false;
  let exact = false;
  const patterns: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const t = args[i].text;
    if (patterns.length === 0 && t.startsWith('-') && t.length > 1) {
      if (t === '--') {
        patterns.push(...args.slice(i + 1).map((w) => w.text));
        break;
      }
      if (t === '--full') fullCommandLine = true;
      else if (t === '--ignore-case') ignoreCase = true;
      else if (t === '--exact') exact = true;
      else if (PGREP_ARG_OPTIONS.has(t)) i++;
      else if (/^-[a-z]+$/.test(t)) {
        if (t.includes('f')) fullCommandLine = true;
        if (t.includes('i')) ignoreCase = true;
        if (t.includes('x')) exact = true;
      }
      // anything else (-9, -KILL, --signal=TERM) is a signal or an ignorable option
      continue;
    }
    patterns.push(t);
  }
  return patterns
    .filter((p) => p.length > 0)
    .map((pattern) => ({ kind: 'pattern', pattern, fullCommandLine, ignoreCase, exact, source }));
}

function parseKillall(args: Word[], source: string): KillTarget[] {
  let regex = false;
  let ignoreCase = false;
  const names: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const t = args[i].text;
    if (t.startsWith('-') && t.length > 1) {
      if (t === '--') {
        names.push(...args.slice(i + 1).map((w) => w.text));
        break;
      }
      if (t === '-m' || t === '-r' || t === '--regexp') regex = true;
      else if (t === '-I' || t === '--ignore-case') ignoreCase = true;
      else if (KILLALL_ARG_OPTIONS.has(t)) i++;
      continue;
    }
    names.push(t);
  }
  return names
    .filter((n) => n.length > 0)
    .map(
      (name): KillTarget =>
        regex
          ? {
              kind: 'pattern',
              pattern: name,
              fullCommandLine: false,
              ignoreCase,
              exact: false,
              source,
            }
          : { kind: 'name', name, ignoreCase, source }
    );
}

/** Ports referenced by lsof `-i` specs, e.g. `-ti:3007`, `-iTCP:3008`, `:5173`. */
function portsFromLsof(args: Word[]): number[] {
  const ports: number[] = [];
  for (const w of args) {
    for (const m of w.text.matchAll(/:(\d{1,5})(?!\d)/g)) ports.push(Number(m[1]));
  }
  return ports;
}

/** `fuser 3007/tcp`, `fuser -n tcp 3007` */
function portsFromFuser(args: Word[]): number[] {
  const ports: number[] = [];
  let namespaceTcp = false;
  for (let i = 0; i < args.length; i++) {
    const t = args[i].text;
    if (t === '-n') {
      namespaceTcp = /^(tcp|udp)$/.test(args[i + 1]?.text ?? '');
      i++;
      continue;
    }
    const m = t.match(/^(\d{1,5})\/(?:tcp|udp)$/);
    if (m) ports.push(Number(m[1]));
    else if (namespaceTcp && /^\d{1,5}$/.test(t)) ports.push(Number(t));
  }
  return ports;
}

/**
 * Targets implied by commands that *produce* PIDs: the left side of
 * `... | xargs kill`, or the inside of `kill $(...)`.
 */
function targetsFromPidSource(commands: SimpleCommand[], source: string): KillTarget[] {
  const targets: KillTarget[] = [];
  const unwrapped = commands.map((c) => unwrap(c).words).filter((w) => w.length > 0);
  const hasPs = unwrapped.some((w) => path.posix.basename(w[0].text) === 'ps');
  for (const words of unwrapped) {
    const name = path.posix.basename(words[0].text);
    const args = words.slice(1);
    if (name === 'lsof') {
      for (const port of portsFromLsof(args)) targets.push({ kind: 'port', port, source });
    } else if (name === 'fuser') {
      for (const port of portsFromFuser(args)) targets.push({ kind: 'port', port, source });
    } else if (name === 'pgrep') {
      targets.push(...parsePgrepLike(args, source));
    } else if (name === 'pidof') {
      for (const w of args.filter((a) => !a.text.startsWith('-'))) {
        targets.push({ kind: 'name', name: w.text, ignoreCase: false, source });
      }
    } else if (name === 'grep' || name === 'egrep' || name === 'rg') {
      // `ps aux | grep vite | awk '{print $2}' | xargs kill`
      // `netstat -anv | grep .3007 | ...`
      const flags = args.filter((a) => a.text.startsWith('-')).map((a) => a.text);
      if (flags.some((f) => /^-[a-zA-Z]*v/.test(f))) continue; // grep -v filters out
      const pattern = args.find((a) => !a.text.startsWith('-'))?.text;
      if (!pattern) continue;
      const portMatch = pattern.match(/[:.](\d{2,5})\b/);
      if (portMatch && !hasPs) {
        targets.push({ kind: 'port', port: Number(portMatch[1]), source });
      } else {
        targets.push({
          kind: 'pattern',
          pattern,
          fullCommandLine: true,
          ignoreCase: flags.some((f) => /^-[a-zA-Z]*i/.test(f)),
          exact: false,
          source,
        });
      }
    }
  }
  return targets;
}

function parseKillArgs(
  words: Word[],
  source: string,
  pipelineBefore: SimpleCommand[],
  viaXargs: boolean
): KillTarget[] {
  const targets: KillTarget[] = [];
  let args = words.slice(1);

  // Signal / option prefix: kill -9, kill -s KILL, kill -n 9, kill -KILL, kill --signal X
  const first = args[0]?.text;
  if (first === '-l' || first === '-L') return [];
  if (first === '-s' || first === '-n' || first === '--signal') {
    args = args.slice(2);
  } else if (
    first !== undefined &&
    first.startsWith('-') &&
    first !== '--' &&
    (args.length > 1 || viaXargs)
  ) {
    args = args.slice(1);
  }
  if (args[0]?.text === '--') args = args.slice(1);

  for (const w of args) {
    if (w.substitutions.length > 0) {
      for (const inner of w.substitutions) {
        targets.push(...targetsFromPidSource(parseShell(inner).flat(), source));
      }
      continue;
    }
    if (/^-?\d+$/.test(w.text)) {
      const n = Number(w.text);
      if (n === -1) targets.push({ kind: 'all', source });
      else if (n <= 0) targets.push({ kind: 'pgid', pgid: -n, source });
      else targets.push({ kind: 'pid', pid: n, source });
    }
    // %1 job specs and $VAR refer to the agent's own shell state: not resolvable, allowed
  }

  if (viaXargs) targets.push(...targetsFromPidSource(pipelineBefore, source));
  return targets;
}

/**
 * Statically find everything a shell command would send a signal to.
 */
export function findKillTargets(command: string, depth = 0): KillTarget[] {
  if (depth > 4 || !KILL_KEYWORD_RE.test(command)) return [];
  const targets: KillTarget[] = [];

  for (const pipeline of parseShell(command)) {
    pipeline.forEach((rawWords, index) => {
      // Substitutions anywhere (e.g. `echo $(pkill vite)`) run too
      for (const w of rawWords) {
        for (const inner of w.substitutions) targets.push(...findKillTargets(inner, depth + 1));
      }

      const { words, viaXargs } = unwrap(rawWords);
      if (words.length === 0) return;
      const name = path.posix.basename(words[0].text);
      const args = words.slice(1);
      const source = rawWords.map((w) => w.text).join(' ');

      if (SHELLS.has(name)) {
        const cIndex = args.findIndex((w) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(w.text));
        const script = cIndex === -1 ? undefined : args[cIndex + 1]?.text;
        if (script) targets.push(...findKillTargets(script, depth + 1));
      } else if (name === 'eval') {
        targets.push(...findKillTargets(args.map((w) => w.text).join(' '), depth + 1));
      } else if (name === 'pkill') {
        targets.push(...parsePgrepLike(args, source));
      } else if (name === 'killall') {
        targets.push(...parseKillall(args, source));
      } else if (name === 'kill') {
        targets.push(...parseKillArgs(words, source, pipeline.slice(0, index), viaXargs));
      } else if (name === 'fuser') {
        if (args.some((w) => /^-[a-zA-Z]*k/.test(w.text))) {
          for (const port of portsFromFuser(args)) targets.push({ kind: 'port', port, source });
        }
      } else if (name === 'kill-port') {
        for (const w of args) {
          if (/^\d{1,5}$/.test(w.text)) {
            targets.push({ kind: 'port', port: Number(w.text), source });
          }
        }
      }
    });
  }
  return targets;
}

// ============================================================================
// Process snapshot
// ============================================================================

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: 5000, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout) => {
        // lsof exits 1 when nothing matches; stdout is authoritative when present
        if (error && !stdout) reject(error);
        else resolve(stdout);
      }
    );
  });
}

/** Parse `ps -A -o pid=,ppid=,pgid=,args=` and `ps -A -o pid=,comm=` output. */
export function parsePsOutput(argsOutput: string, commOutput: string): ProcessInfo[] {
  const names = new Map<number, string>();
  for (const line of commOutput.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(.*)$/);
    if (m) names.set(Number(m[1]), path.posix.basename(m[2].trim()));
  }
  const processes: ProcessInfo[] = [];
  for (const line of argsOutput.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s?(.*)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    processes.push({
      pid,
      ppid: Number(m[2]),
      pgid: Number(m[3]),
      name: names.get(pid) ?? '',
      args: m[4].trim(),
    });
  }
  return processes;
}

/**
 * Instabuild's processes: the server, its ancestors, and every descendant of
 * those ancestors except the server's own subtree (where agents run).
 * PID 0/1 (init/launchd) are never treated as ancestors.
 */
export function computeProtectedPids(processes: ProcessInfo[], selfPid: number): Set<number> {
  const byPid = new Map(processes.map((p) => [p.pid, p]));
  const children = new Map<number, number[]>();
  for (const p of processes) {
    if (p.pid === p.ppid) continue;
    const list = children.get(p.ppid);
    if (list) list.push(p.pid);
    else children.set(p.ppid, [p.pid]);
  }
  const descendants = (root: number): Set<number> => {
    const out = new Set<number>();
    const stack = [root];
    while (stack.length > 0) {
      const pid = stack.pop()!;
      for (const child of children.get(pid) ?? []) {
        if (!out.has(child)) {
          out.add(child);
          stack.push(child);
        }
      }
    }
    return out;
  };

  const ancestors: number[] = [];
  const seen = new Set<number>([selfPid]);
  let cursor = byPid.get(selfPid)?.ppid;
  while (cursor !== undefined && cursor > 1 && !seen.has(cursor)) {
    seen.add(cursor);
    ancestors.push(cursor);
    cursor = byPid.get(cursor)?.ppid;
  }

  const agentSubtree = descendants(selfPid);
  const protectedPids = new Set<number>([selfPid, ...ancestors]);
  for (const ancestor of ancestors) {
    for (const pid of descendants(ancestor)) {
      if (!agentSubtree.has(pid)) protectedPids.add(pid);
    }
  }
  return protectedPids;
}

async function lsofListeners(port: number): Promise<number[]> {
  try {
    const out = await run('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN']);
    return out
      .split('\n')
      .map((l) => Number(l.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
  } catch {
    return [];
  }
}

/** Live snapshot of the process table, or null where `ps` is unavailable (Windows). */
export async function snapshotProcesses(): Promise<ProcessSnapshot | null> {
  if (process.platform === 'win32') return null;
  try {
    const [argsOut, commOut] = await Promise.all([
      run('ps', ['-A', '-o', 'pid=,ppid=,pgid=,args=']),
      run('ps', ['-A', '-o', 'pid=,comm=']),
    ]);
    const processes = parsePsOutput(argsOut, commOut);
    if (processes.length === 0) return null;
    return {
      processes,
      protectedPids: computeProtectedPids(processes, process.pid),
      listenersOnPort: lsofListeners,
    };
  } catch (error) {
    logger.warn('Could not read the process table:', error);
    return null;
  }
}

/** Fallback when the process table can't be read: protect at least this server process. */
function selfOnlySnapshot(): ProcessSnapshot {
  const self: ProcessInfo = {
    pid: process.pid,
    ppid: process.ppid,
    pgid: -1,
    name: path.basename(process.execPath),
    args: process.argv.join(' '),
  };
  return {
    processes: [self],
    protectedPids: new Set([process.pid]),
    listenersOnPort: async () => [],
  };
}

// ============================================================================
// Evaluation
// ============================================================================

/** Ports Instabuild itself serves on (server API and web UI). */
export function getProtectedPorts(env: NodeJS.ProcessEnv = process.env): Set<number> {
  const ports = new Set<number>();
  for (const value of [env.PORT ?? '3008', readEnv('INSTABUILD_WEB_PORT', env) ?? '3007']) {
    const n = Number.parseInt(value, 10);
    if (Number.isInteger(n) && n > 0) ports.add(n);
  }
  return ports;
}

function compilePattern(target: PatternTarget): (s: string) => boolean {
  try {
    const re = new RegExp(
      target.exact ? `^(?:${target.pattern})$` : target.pattern,
      target.ignoreCase ? 'i' : ''
    );
    return (s) => re.test(s);
  } catch {
    const needle = target.ignoreCase ? target.pattern.toLowerCase() : target.pattern;
    return (s) => (target.ignoreCase ? s.toLowerCase() : s).includes(needle);
  }
}

function matchesTarget(target: KillTarget, p: ProcessInfo): boolean {
  switch (target.kind) {
    case 'pattern':
      return compilePattern(target)(target.fullCommandLine ? p.args : p.name);
    case 'name': {
      const eq = (a: string, b: string) =>
        target.ignoreCase ? a.toLowerCase() === b.toLowerCase() : a === b;
      if (target.name.includes('/')) return eq(p.args.split(' ')[0] ?? '', target.name);
      // Linux truncates comm to 15 characters
      return eq(p.name, target.name) || eq(p.name, target.name.slice(0, 15));
    }
    case 'pid':
      return p.pid === target.pid;
    case 'pgid':
      return p.pgid === target.pgid;
    case 'all':
      return true;
    case 'port':
      return false; // resolved via listeners
  }
}

function describeProcess(p: ProcessInfo): string {
  const args = p.args.length > 80 ? `${p.args.slice(0, 77)}...` : p.args;
  return `pid ${p.pid} \`${args || p.name}\``;
}

function blockedReason(source: string, detail: string, protectedPorts: Set<number>): string {
  return [
    `Blocked by Instabuild: \`${source}\` would stop Instabuild's own processes (${detail}).`,
    'Instabuild runs on this machine next to your work, and killing it aborts this Run.',
    'Only stop processes you started yourself: kill them by PID (save `$!` when you start a server),',
    'or by the port your own server listens on (e.g. `lsof -ti:5173 | xargs kill`).',
    'Do not use broad patterns such as `pkill node`, `pkill -f vite` or `killall node`,',
    `and do not use Instabuild's ports (${[...protectedPorts].join(', ')}) for your own servers.`,
  ].join(' ');
}

/**
 * Decide whether signalling the given targets would hit Instabuild.
 */
export async function evaluateKillTargets(
  targets: KillTarget[],
  snapshot: ProcessSnapshot,
  protectedPorts: Set<number> = getProtectedPorts()
): Promise<GuardVerdict> {
  const block = (source: string, detail: string): GuardVerdict => ({
    allowed: false,
    reason: blockedReason(source, detail, protectedPorts),
  });

  for (const target of targets) {
    if (target.kind === 'all') {
      return block(target.source, 'kill -1 signals every process you own');
    }
    if (target.kind === 'pgid' && target.pgid === 0) {
      return block(target.source, 'process group 0 can include the Instabuild server');
    }
    if (target.kind === 'port') {
      if (protectedPorts.has(target.port)) {
        return block(target.source, `port ${target.port} belongs to Instabuild`);
      }
      const listeners = await snapshot.listenersOnPort(target.port);
      const hit = listeners.find((pid) => snapshot.protectedPids.has(pid));
      if (hit !== undefined) {
        const p = snapshot.processes.find((proc) => proc.pid === hit);
        return block(target.source, p ? describeProcess(p) : `pid ${hit}`);
      }
      continue;
    }
    if (target.kind === 'pid' && snapshot.protectedPids.has(target.pid)) {
      const p = snapshot.processes.find((proc) => proc.pid === target.pid);
      return block(target.source, p ? describeProcess(p) : `pid ${target.pid}`);
    }
    const hits = snapshot.processes.filter(
      (p) => snapshot.protectedPids.has(p.pid) && matchesTarget(target, p)
    );
    if (hits.length > 0) {
      return block(target.source, hits.slice(0, 3).map(describeProcess).join(', '));
    }
  }
  return { allowed: true };
}

export interface CheckShellCommandOptions {
  /** Override the process snapshot (tests) */
  snapshot?: () => Promise<ProcessSnapshot | null>;
  protectedPorts?: Set<number>;
}

/**
 * Check an agent shell command before it runs. Commands that don't kill
 * anything are allowed without touching the process table.
 */
export async function checkShellCommand(
  command: string,
  options: CheckShellCommandOptions = {}
): Promise<GuardVerdict> {
  try {
    const targets = findKillTargets(command);
    if (targets.length === 0) return { allowed: true };
    const snapshot = (await (options.snapshot ?? snapshotProcesses)()) ?? selfOnlySnapshot();
    const verdict = await evaluateKillTargets(targets, snapshot, options.protectedPorts);
    if (!verdict.allowed) logger.warn(`Blocked agent command: ${command}`);
    return verdict;
  } catch (error) {
    // Fail closed: we only get here for commands that kill processes
    logger.error('Process guard failed; blocking command', error);
    return {
      allowed: false,
      reason:
        'Blocked by Instabuild: could not verify that this command leaves Instabuild running. ' +
        'Kill only processes you started, by PID or by your own server port.',
    };
  }
}
