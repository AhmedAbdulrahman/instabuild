import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import {
  detectTestCommand,
  runTestCommand,
  runServerVerification,
  decideCompletion,
  NO_TEST_COMMAND_REASON,
  verifyAndDecide,
} from '@/lib/server-verification.js';

let root: string;
let project: string;
let worktree: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'server-verif-'));
  project = path.join(root, 'project');
  worktree = path.join(root, 'worktree');
  await fs.mkdir(project);
  await fs.mkdir(worktree);
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const run = (extra: Partial<Parameters<typeof runServerVerification>[0]> = {}) =>
  runServerVerification({
    projectPath: project,
    worktreePath: worktree,
    configuredCommand: 'exit 0',
    agentOutput: '',
    ...extra,
  });

describe('detectTestCommand', () => {
  it('uses the package.json test script', async () => {
    await fs.writeFile(
      path.join(worktree, 'package.json'),
      JSON.stringify({ scripts: { test: 'vitest run' } })
    );
    expect(await detectTestCommand(worktree)).toBe('npm test');
    await fs.writeFile(path.join(worktree, 'pnpm-lock.yaml'), '');
    expect(await detectTestCommand(worktree)).toBe('pnpm test');
  });

  it("ignores npm's placeholder test script", async () => {
    await fs.writeFile(
      path.join(worktree, 'package.json'),
      JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } })
    );
    expect(await detectTestCommand(worktree)).toBeNull();
  });

  it('returns null for an empty repo', async () => {
    expect(await detectTestCommand(worktree)).toBeNull();
  });
});

describe('runTestCommand', () => {
  it('passes on exit 0 and keeps the output', async () => {
    const r = await runTestCommand({ command: 'echo hello', cwd: worktree });
    expect(r).toMatchObject({ outcome: 'passed', exitCode: 0 });
    expect(r.outputTail).toContain('hello');
  });

  it('fails on a non-zero exit and keeps only the tail of the output', async () => {
    const r = await runTestCommand({
      command: "node -e \"console.log('x'.repeat(500)+'END'); process.exit(3)\"",
      cwd: worktree,
      tailChars: 50,
    });
    expect(r).toMatchObject({ outcome: 'failed', exitCode: 3 });
    expect(r.outputTail.length).toBeLessThanOrEqual(50);
    expect(r.outputTail).toContain('END');
  });

  it('times out and kills the process', async () => {
    const r = await runTestCommand({ command: 'sleep 30', cwd: worktree, timeoutMs: 200 });
    expect(r.outcome).toBe('timed_out');
    expect(r.durationMs).toBeLessThan(10000);
  });

  it('runs in the given directory', async () => {
    const r = await runTestCommand({ command: 'pwd', cwd: worktree });
    expect(r.outputTail.trim()).toBe(await fs.realpath(worktree));
  });
});

describe('runServerVerification', () => {
  it('records a pass for a configured command', async () => {
    const v = await run();
    expect(v).toMatchObject({
      outcome: 'passed',
      command: 'exit 0',
      commandSource: 'configured',
      commandConfirmed: true,
    });
  });

  it('records a failure with a reason and the output tail', async () => {
    const v = await run({ configuredCommand: 'echo boom; exit 2' });
    expect(v.outcome).toBe('failed');
    expect(v.reason).toContain('exit code 2');
    expect(v.outputTail).toContain('boom');
  });

  it('records a timeout', async () => {
    const v = await run({ configuredCommand: 'sleep 30', timeoutMs: 200 });
    expect(v.outcome).toBe('timed_out');
    expect(v.reason).toContain('timed out');
  });

  it('runs a detected command but marks it unconfirmed', async () => {
    await fs.writeFile(
      path.join(worktree, 'package.json'),
      JSON.stringify({ scripts: { test: 'echo detected-ran' } })
    );
    const v = await run({ configuredCommand: undefined });
    expect(v).toMatchObject({
      outcome: 'passed',
      command: 'npm test',
      commandSource: 'detected',
      commandConfirmed: false,
    });
    expect(v.outputTail).toContain('detected-ran');
  });

  it('reports no_command when none is set or detectable', async () => {
    const v = await run({ configuredCommand: undefined });
    expect(v.outcome).toBe('no_command');
  });

  it('runs in the Worktree, never in the Project copy', async () => {
    await fs.writeFile(path.join(worktree, 'marker'), '');
    const v = await run({ configuredCommand: 'ls' });
    expect(v.outputTail).toContain('marker');
    const inProject = await run({ worktreePath: project });
    expect(inProject.outcome).toBe('error');
    expect(inProject.command).toBeUndefined();
    const none = await run({ worktreePath: null });
    expect(none.outcome).toBe('error');
  });

  it('blocks a test command that would kill Instabuild', async () => {
    const v = await run({ configuredCommand: 'pkill -f vite' });
    expect(v.outcome).toBe('error');
    expect(v.reason).toContain('blocked');
  });

  it('keeps the Agent report as extra information', async () => {
    const v = await run({ agentOutput: '<verification>failed</verification>' });
    expect(v.agentReport).toBe('failed');
  });
});

describe('decideCompletion', () => {
  const passed = { outcome: 'passed', ranAt: '' } as const;

  it('verifies on a server pass even if the Agent reported failed', () => {
    expect(decideCompletion(false, '<verification>failed</verification>', { ...passed })).toEqual({
      status: 'verified',
    });
  });

  it('needs review on a server failure even if the Agent reported passed', () => {
    const r = decideCompletion(false, '<verification>passed</verification>', {
      outcome: 'failed',
      reason: 'server-run tests failed (exit code 1)',
      ranAt: '',
    });
    expect(r.status).toBe('needs_review');
    expect(r.notVerifiedReason).toContain('failed');
  });

  it.each(['timed_out', 'error'] as const)('needs review on %s', (outcome) => {
    expect(
      decideCompletion(false, '<verification>passed</verification>', {
        outcome,
        reason: 'x',
        ranAt: '',
      }).status
    ).toBe('needs_review');
  });

  it('needs review when there is no test command, whatever the Agent reported', () => {
    const none = { outcome: 'no_command', ranAt: '' } as const;
    const r = decideCompletion(false, '<verification>passed</verification>', { ...none });
    expect(r.status).toBe('needs_review');
    expect(r.notVerifiedReason).toBe(NO_TEST_COMMAND_REASON);
    expect(decideCompletion(false, '', { ...none }).status).toBe('needs_review');
  });

  it('skipped tests are never verified', () => {
    expect(decideCompletion(true, '<verification>passed</verification>', null).status).toBe(
      'needs_review'
    );
  });
});

describe('verifyAndDecide', () => {
  it('does not run tests when skipTests is set', async () => {
    const r = await verifyAndDecide({
      projectPath: project,
      worktreePath: worktree,
      configuredCommand: 'touch ran',
      agentOutput: '',
      skipTests: true,
    });
    expect(r.verification).toBeNull();
    await expect(fs.access(path.join(worktree, 'ran'))).rejects.toThrow();
  });
});
