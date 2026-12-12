import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Feature } from '@instabuild/types';
import {
  RunPullRequestService,
  type RunPullRequestDeps,
} from '../../../src/services/run-pull-request-service.js';
import type { CreatePRResult } from '../../../src/services/create-pr-service.js';

vi.mock('@instabuild/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@instabuild/platform')>()),
  spawnProcess: vi.fn(),
}));

const feature: Feature = {
  id: 'feature-1',
  title: 'Add login',
  category: 'auth',
  description: 'Add a login form',
  status: 'verified',
  branchName: 'feature/add-login',
};

const created = (overrides: Partial<CreatePRResult> = {}): CreatePRResult => ({
  branch: 'feature/add-login',
  committed: true,
  commitHash: 'abc12345',
  pushed: true,
  prUrl: 'https://github.com/o/r/pull/7',
  prNumber: 7,
  prCreated: true,
  prAlreadyExisted: false,
  ghCliAvailable: true,
  ...overrides,
});

describe('RunPullRequestService', () => {
  let deps: RunPullRequestDeps & {
    createPullRequest: ReturnType<typeof vi.fn>;
    recordPullRequest: ReturnType<typeof vi.fn>;
    setStatus: ReturnType<typeof vi.fn>;
    getMergeable: ReturnType<typeof vi.fn>;
  };
  let service: RunPullRequestService;

  beforeEach(() => {
    deps = {
      createPullRequest: vi.fn().mockResolvedValue(created()),
      getBaseBranch: vi.fn().mockResolvedValue('main'),
      getMergeable: vi.fn().mockResolvedValue('MERGEABLE'),
      recordPullRequest: vi.fn().mockResolvedValue(undefined),
      setStatus: vi.fn().mockResolvedValue(undefined),
      sleep: vi.fn().mockResolvedValue(undefined),
    };
    service = new RunPullRequestService(deps);
  });

  const open = () =>
    service.openForFinishedRun({
      projectPath: '/project',
      feature,
      worktreePath: '/project/.worktrees/add-login',
    });

  it('opens a pull request from the Feature worktree against the main branch', async () => {
    await open();

    expect(deps.createPullRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreePath: '/project/.worktrees/add-login',
        projectPath: '/project',
        baseBranch: 'main',
        commitMessage: 'Add login',
        describeChanges: true,
      })
    );
  });

  it('records the pull request on the Feature and leaves its status alone when mergeable', async () => {
    await open();

    expect(deps.recordPullRequest).toHaveBeenCalledWith(
      '/project',
      'feature-1',
      expect.objectContaining({ url: 'https://github.com/o/r/pull/7', number: 7 })
    );
    expect(deps.setStatus).not.toHaveBeenCalled();
  });

  it('marks the Feature Conflicted when GitHub says the pull request has conflicts', async () => {
    deps.getMergeable.mockResolvedValue('CONFLICTING');

    await open();

    expect(deps.getMergeable).toHaveBeenCalledWith(
      '/project/.worktrees/add-login',
      'https://github.com/o/r/pull/7'
    );
    expect(deps.setStatus).toHaveBeenCalledWith('/project', 'feature-1', 'merge_conflict');
  });

  it('waits for GitHub to compute the mergeable state, then marks Conflicted', async () => {
    deps.getMergeable
      .mockResolvedValueOnce('UNKNOWN')
      .mockResolvedValueOnce('UNKNOWN')
      .mockResolvedValueOnce('CONFLICTING');

    await open();

    expect(deps.getMergeable).toHaveBeenCalledTimes(3);
    expect(deps.setStatus).toHaveBeenCalledWith('/project', 'feature-1', 'merge_conflict');
  });

  it('gives up quietly when the mergeable state stays unknown or cannot be read', async () => {
    deps.getMergeable.mockResolvedValue('UNKNOWN');
    await open();
    expect(deps.setStatus).not.toHaveBeenCalled();

    deps.getMergeable.mockRejectedValue(new Error('gh down'));
    await expect(open()).resolves.toBeUndefined();
    expect(deps.setStatus).not.toHaveBeenCalled();
  });

  it('records a failure on the Feature, and does not throw, when opening fails', async () => {
    deps.createPullRequest.mockRejectedValue(new Error('push rejected'));

    await expect(open()).resolves.toBeUndefined();

    expect(deps.recordPullRequest).toHaveBeenCalledWith(
      '/project',
      'feature-1',
      expect.objectContaining({ error: 'push rejected' })
    );
    expect(deps.setStatus).not.toHaveBeenCalled();
  });

  it('records why when the GitHub CLI is missing', async () => {
    deps.createPullRequest.mockResolvedValue(
      created({ prUrl: null, prCreated: false, prError: 'gh_cli_not_available' })
    );

    await open();

    expect(deps.recordPullRequest).toHaveBeenCalledWith(
      '/project',
      'feature-1',
      expect.objectContaining({ error: expect.stringContaining('GitHub CLI') })
    );
  });

  it('does not throw when recording the outcome fails too', async () => {
    deps.createPullRequest.mockRejectedValue(new Error('boom'));
    deps.recordPullRequest.mockRejectedValue(new Error('disk full'));

    await expect(open()).resolves.toBeUndefined();
  });

  it('does nothing for a Feature without a worktree or branch', async () => {
    await service.openForFinishedRun({ projectPath: '/project', feature, worktreePath: null });
    await service.openForFinishedRun({
      projectPath: '/project',
      feature: { ...feature, branchName: undefined },
      worktreePath: '/wt',
    });

    expect(deps.createPullRequest).not.toHaveBeenCalled();
  });
});
