/**
 * Server-side verification (ADR 0001, #14): the server runs the Project's tests
 * in the Feature's Worktree, and only a real pass makes the Feature Verified.
 *
 * The Agent's own `<verification>` report stays on the record as extra
 * information. It decides Verified only when there is no test command at all.
 */

import { spawn } from 'child_process';
import fs from 'fs/promises';
import path from 'path';
import type { Feature, ServerVerification } from '@instabuild/types';
import { atomicWriteJson, readJsonWithRecovery, DEFAULT_BACKUP_COUNT } from '@instabuild/utils';
import { getFeatureDir } from '@instabuild/platform';
import { checkShellCommand } from './process-guard.js';
import { readVerificationResult, type CompletionStatus } from './verification-result.js';

/** How long the tests may run before they count as a timeout */
export const DEFAULT_TEST_TIMEOUT_MS = 10 * 60 * 1000;
/** How much of the end of the output is kept on the Feature */
export const OUTPUT_TAIL_CHARS = 8000;

/** npm's placeholder `test` script, which exits 1 without testing anything */
const NPM_DEFAULT_TEST_SCRIPT = /no test specified/i;

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Guess a Project's test command from the repo. Returns null when nothing
 * recognisable is there. A guess is never treated as confirmed.
 */
export async function detectTestCommand(dir: string): Promise<string | null> {
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf-8'));
    const script = pkg?.scripts?.test;
    if (typeof script === 'string' && script.trim() && !NPM_DEFAULT_TEST_SCRIPT.test(script)) {
      if (await exists(path.join(dir, 'pnpm-lock.yaml'))) return 'pnpm test';
      if (await exists(path.join(dir, 'yarn.lock'))) return 'yarn test';
      return 'npm test';
    }
  } catch {
    /* no readable package.json */
  }
  if (await exists(path.join(dir, 'go.mod'))) return 'go test ./...';
  if (await exists(path.join(dir, 'Cargo.toml'))) return 'cargo test';
  return null;
}

export interface TestRunOutcome {
  outcome: 'passed' | 'failed' | 'timed_out' | 'error';
  exitCode: number | null;
  durationMs: number;
  outputTail: string;
}

function killTree(pid: number | undefined, signal: NodeJS.Signals): void {
  if (!pid) return;
  try {
    // Negative PID signals the whole process group (the shell and the test runners under it)
    if (process.platform === 'win32') process.kill(pid, signal);
    else process.kill(-pid, signal);
  } catch {
    /* already gone */
  }
}

/** Runs a shell command in `cwd` with a timeout, keeping only the tail of its output */
export function runTestCommand(options: {
  command: string;
  cwd: string;
  timeoutMs?: number;
  tailChars?: number;
}): Promise<TestRunOutcome> {
  const {
    command,
    cwd,
    timeoutMs = DEFAULT_TEST_TIMEOUT_MS,
    tailChars = OUTPUT_TAIL_CHARS,
  } = options;
  const started = Date.now();

  return new Promise((resolve) => {
    let tail = '';
    let timedOut = false;
    let settled = false;
    const append = (chunk: Buffer) => {
      tail = (tail + chunk.toString('utf-8')).slice(-tailChars);
    };
    const finish = (outcome: TestRunOutcome['outcome'], exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ outcome, exitCode, durationMs: Date.now() - started, outputTail: tail });
    };

    const child = spawn(command, {
      cwd,
      shell: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CI: 'true' },
    });
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid, 'SIGTERM');
      setTimeout(() => killTree(child.pid, 'SIGKILL'), 2000).unref();
      // Don't wait for stdio to close if a grandchild holds it open
      setTimeout(() => finish('timed_out', null), 3000).unref();
    }, timeoutMs);

    child.on('error', (error) => {
      tail = `${tail}\n${error.message}`.slice(-tailChars);
      finish('error', null);
    });
    child.on('close', (code) => {
      if (timedOut) finish('timed_out', code);
      else finish(code === 0 ? 'passed' : 'failed', code);
    });
  });
}

export interface RunServerVerificationOptions {
  projectPath: string;
  /** The Feature's Worktree. Tests never run anywhere else. */
  worktreePath: string | null;
  /** The Project's `testCommand` setting, if set */
  configuredCommand?: string | null;
  agentOutput: string;
  timeoutMs?: number;
}

const OUTCOME_REASONS = {
  failed: (exit: number | null) => `server-run tests failed (exit code ${exit})`,
  timed_out: (ms: number) => `server-run tests timed out after ${Math.round(ms / 1000)}s`,
};

/** Runs the Project's tests in the Feature's Worktree and records what happened */
export async function runServerVerification(
  options: RunServerVerificationOptions
): Promise<ServerVerification> {
  const { projectPath, worktreePath, agentOutput } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
  const agentReport = readVerificationResult(agentOutput);
  const ranAt = new Date().toISOString();

  if (!worktreePath || path.resolve(worktreePath) === path.resolve(projectPath)) {
    return {
      outcome: 'error',
      reason: 'tests were not run: the Feature has no Worktree, and tests only run in a Worktree',
      agentReport,
      ranAt,
    };
  }

  const configured = options.configuredCommand?.trim();
  const command = configured || (await detectTestCommand(worktreePath)) || undefined;
  if (!command) {
    return {
      outcome: 'no_command',
      reason: 'no test command is configured and none could be detected',
      agentReport,
      ranAt,
    };
  }
  const commandSource = configured ? 'configured' : 'detected';
  const base = { command, commandSource, commandConfirmed: !!configured, agentReport } as const;

  const verdict = await checkShellCommand(command);
  if (!verdict.allowed) {
    return {
      outcome: 'error',
      ...base,
      reason: `test command was blocked: ${verdict.reason}`,
      ranAt,
    };
  }

  const run = await runTestCommand({ command, cwd: path.resolve(worktreePath), timeoutMs });
  const reason =
    run.outcome === 'passed'
      ? undefined
      : run.outcome === 'failed'
        ? OUTCOME_REASONS.failed(run.exitCode)
        : run.outcome === 'timed_out'
          ? OUTCOME_REASONS.timed_out(timeoutMs)
          : 'tests could not be started';
  return {
    outcome: run.outcome,
    ...base,
    exitCode: run.exitCode,
    durationMs: run.durationMs,
    outputTail: run.outputTail,
    reason,
    ranAt,
  };
}

/** Why a Feature without a server-run check is not Verified. */
export const NO_TEST_COMMAND_REASON =
  'no test command, so the server could not check this work; set one in Project settings';

/**
 * The Feature's final status. Only the server's own test run can make a
 * Feature Verified (ADR 0001). Without a test command there is no automated
 * check, so a person must review it; the Agent's own report never decides.
 */
export function decideCompletion(
  skipTests: boolean | undefined,
  _agentOutput: string,
  verification: ServerVerification | null
): { status: CompletionStatus; notVerifiedReason?: string } {
  if (skipTests) return { status: 'needs_review' };
  if (!verification || verification.outcome === 'no_command') {
    return { status: 'needs_review', notVerifiedReason: NO_TEST_COMMAND_REASON };
  }
  if (verification.outcome === 'passed') return { status: 'verified' };
  return { status: 'needs_review', notVerifiedReason: verification.reason };
}

/**
 * Runs the server verification (unless tests are skipped) and decides the
 * final status. Shared by a Run's completion and by pipeline resume paths.
 */
export async function verifyAndDecide(
  options: RunServerVerificationOptions & { skipTests?: boolean }
): Promise<{
  status: CompletionStatus;
  notVerifiedReason?: string;
  verification: ServerVerification | null;
}> {
  const verification = options.skipTests ? null : await runServerVerification(options);
  return {
    ...decideCompletion(options.skipTests, options.agentOutput, verification),
    verification,
  };
}

/**
 * Stores the verification on the Feature's record. Call it before the status
 * update, so the status-changed event reaches the UI with the record in place.
 */
export async function saveServerVerification(
  projectPath: string,
  featureId: string,
  verification: ServerVerification | null
): Promise<void> {
  const featurePath = path.join(getFeatureDir(projectPath, featureId), 'feature.json');
  const { data: feature } = await readJsonWithRecovery<Feature | null>(featurePath, null, {
    maxBackups: DEFAULT_BACKUP_COUNT,
    autoRestore: true,
  });
  if (!feature) return;
  if (verification) feature.serverVerification = verification;
  else delete feature.serverVerification;
  await atomicWriteJson(featurePath, feature, { backupCount: DEFAULT_BACKUP_COUNT });
}
