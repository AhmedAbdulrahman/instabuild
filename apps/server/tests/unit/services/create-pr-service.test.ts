import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createPullRequest } from '../../../src/services/create-pr-service.js';
import { spawnProcess } from '@instabuild/platform';
import {
  generatePRDescription,
  loadPRDescriptionContext,
} from '../../../src/services/pr-description-service.js';
import { resolvePrTarget } from '../../../src/services/pr-service.js';
import { execGitCommand } from '../../../src/lib/git.js';
import { execAsync, isGhCliAvailable } from '../../../src/routes/worktree/common.js';
import { updateWorktreePRInfo } from '../../../src/lib/worktree-metadata.js';

vi.mock('@instabuild/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@instabuild/platform')>()),
  spawnProcess: vi.fn(),
}));

vi.mock('../../../src/routes/worktree/common.js', () => ({
  getErrorMessage: (e: unknown) => String(e),
  execAsync: vi.fn(async (cmd: string) => ({
    stdout: cmd.startsWith('git rev-parse --abbrev-ref') ? 'feature/x\n' : '',
    stderr: '',
  })),
  execEnv: {},
  isValidBranchName: () => true,
  isValidRemoteName: () => true,
  isGhCliAvailable: vi.fn().mockResolvedValue(true),
}));

vi.mock('../../../src/lib/git.js', () => ({ execGitCommand: vi.fn().mockResolvedValue('') }));

vi.mock('../../../src/services/pr-service.js', () => ({
  resolvePrTarget: vi.fn().mockResolvedValue({
    repoUrl: 'https://github.com/o/r',
    upstreamRepo: null,
    originOwner: null,
  }),
}));

vi.mock('../../../src/lib/worktree-metadata.js', () => ({
  updateWorktreePRInfo: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../src/services/pr-description-service.js', () => ({
  generatePRDescription: vi.fn(),
  loadPRDescriptionContext: vi.fn(),
  finalizePRBody: vi.fn((content: string) => content),
}));

const spawn = vi.mocked(spawnProcess);
const generate = vi.mocked(generatePRDescription);
const loadContext = vi.mocked(loadPRDescriptionContext);

const params = { worktreePath: '/wt', projectPath: '/project', describeChanges: true };

/** The args of the `gh pr create` call, if any */
const createArgs = () =>
  spawn.mock.calls.map((c) => c[0].args).find((a) => a[0] === 'pr' && a[1] === 'create');

describe('createPullRequest', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(resolvePrTarget).mockResolvedValue({
      repoUrl: 'https://github.com/o/r',
      upstreamRepo: null,
      originOwner: null,
    } as Awaited<ReturnType<typeof resolvePrTarget>>);
    vi.mocked(execGitCommand).mockResolvedValue('');
    vi.mocked(isGhCliAvailable).mockResolvedValue(true);
    vi.mocked(updateWorktreePRInfo).mockResolvedValue(undefined);
    loadContext.mockResolvedValue({ issueReference: { githubIssueNumber: 35 } });
    generate.mockResolvedValue({ title: 'Generated title', body: 'Generated body\n\nCloses #35' });
  });

  it('refuses before any commit or push when the branch is the base branch', async () => {
    vi.mocked(execAsync).mockResolvedValueOnce({ stdout: 'main\n', stderr: '' } as never);

    await expect(createPullRequest(params)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('needs a Feature branch'),
    });
    expect(execGitCommand).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('refuses a custom base branch too', async () => {
    vi.mocked(execAsync).mockResolvedValueOnce({ stdout: 'develop\n', stderr: '' } as never);

    await expect(createPullRequest({ ...params, baseBranch: 'develop' })).rejects.toMatchObject({
      status: 400,
    });
    expect(execGitCommand).not.toHaveBeenCalled();
  });

  it('commits without .instabuild and skips the commit when only .instabuild changed', async () => {
    vi.mocked(execGitCommand).mockImplementation(async (args: string[]) =>
      args[0] === 'status' ? ' M src/a.ts\n' : ''
    );
    spawn.mockResolvedValue({ exitCode: 0, stderr: '', stdout: '[]' });
    await createPullRequest(params).catch(() => undefined);
    const calls = vi.mocked(execGitCommand).mock.calls.map((c) => c[0]);
    expect(calls).toContainEqual(['status', '--porcelain', '--', '.', ':(exclude).instabuild']);
    expect(calls).toContainEqual(['add', '-A', '--', '.', ':(exclude).instabuild']);

    vi.mocked(execGitCommand).mockClear();
    vi.mocked(execGitCommand).mockResolvedValue('');
    await createPullRequest(params).catch(() => undefined);
    expect(vi.mocked(execGitCommand).mock.calls.map((c) => c[0][0])).not.toContain('commit');
  });

  it('says a rejected GH_TOKEN is the cause when gh answers 401', async () => {
    vi.stubEnv('GH_TOKEN', 'ghp_secret_value');
    try {
      spawn.mockImplementation(async ({ args }) =>
        args[1] === 'create'
          ? { exitCode: 1, stderr: 'HTTP 401: Bad credentials', stdout: '' }
          : { exitCode: 0, stderr: '', stdout: '[]' }
      );
      const result = await createPullRequest(params);
      expect(result.prError).toContain('GH_TOKEN is set');
      expect(result.prError).toContain('gh auth login');
      expect(result.prError).not.toContain('ghp_secret_value');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('returns an existing PR without generating a description', async () => {
    spawn.mockResolvedValueOnce({
      exitCode: 0,
      stderr: '',
      stdout: JSON.stringify([
        {
          number: 12,
          url: 'https://github.com/o/r/pull/12',
          title: 'Old',
          state: 'OPEN',
          createdAt: '2026-01-01T00:00:00Z',
        },
      ]),
    });

    const result = await createPullRequest(params);

    expect(generate).not.toHaveBeenCalled();
    expect(loadContext).not.toHaveBeenCalled();
    expect(createArgs()).toBeUndefined();
    expect(result).toMatchObject({
      prUrl: 'https://github.com/o/r/pull/12',
      prNumber: 12,
      prAlreadyExisted: true,
      prCreated: true,
    });
    expect(updateWorktreePRInfo).toHaveBeenCalledWith(
      '/project',
      'feature/x',
      expect.objectContaining({ number: 12, state: 'OPEN' })
    );
  });

  it('generates the description once when no PR exists, with the Closes line', async () => {
    spawn.mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: '[]' }).mockResolvedValueOnce({
      exitCode: 0,
      stderr: '',
      stdout: 'https://github.com/o/r/pull/40\n',
    });

    const result = await createPullRequest(params);

    expect(generate).toHaveBeenCalledTimes(1);
    const args = createArgs()!;
    expect(args[args.indexOf('--body') + 1]).toContain('Closes #35');
    expect(args[args.indexOf('--title') + 1]).toBe('Generated title');
    expect(result).toMatchObject({ prNumber: 40, prAlreadyExisted: false });
  });

  it('adds no Closes line to a body the user wrote', async () => {
    spawn.mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: '[]' }).mockResolvedValueOnce({
      exitCode: 0,
      stderr: '',
      stdout: 'https://github.com/o/r/pull/41\n',
    });

    await createPullRequest({ ...params, prBody: 'My own words' });

    expect(generate).not.toHaveBeenCalled();
    const args = createArgs()!;
    expect(args[args.indexOf('--body') + 1]).toBe('My own words');
  });

  it('still strips AI attribution from a body the user wrote', async () => {
    spawn.mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: '[]' }).mockResolvedValueOnce({
      exitCode: 0,
      stderr: '',
      stdout: 'https://github.com/o/r/pull/42\n',
    });

    await createPullRequest({
      ...params,
      prBody: 'Words\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)',
    });

    const args = createArgs()!;
    expect(args[args.indexOf('--body') + 1]).not.toMatch(/generated with/i);
  });
});
