import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Feature } from '@instabuild/types';

vi.mock('../../../src/lib/secure-fs.js', () => ({ mkdir: vi.fn().mockResolvedValue(undefined) }));

import { FeatureWorktreeService } from '../../../src/services/feature-worktree-service.js';

function feature(overrides: Partial<Feature> = {}): Feature {
  return { id: 'f1', category: 'c', description: 'Fix login', title: 'Fix login', ...overrides };
}

describe('FeatureWorktreeService', () => {
  const generate = vi.fn();
  const find = vi.fn();
  const update = vi.fn(async () => ({}) as Feature);
  const git = vi.fn();
  let service: FeatureWorktreeService;

  beforeEach(() => {
    vi.resetAllMocks();
    update.mockResolvedValue({} as Feature);
    find.mockResolvedValue(null);
    git.mockResolvedValue('');
    service = new FeatureWorktreeService(
      { generate },
      { findWorktreeForBranch: find },
      { update },
      git as never
    );
  });

  it('names a branch for a Feature with none, saves it, and creates its Worktree', async () => {
    generate.mockResolvedValue({ success: true, branchName: 'feat/fix-login' });
    // branch does not exist yet
    git.mockImplementation(async (args: string[]) => {
      if (args[0] === 'rev-parse') throw new Error('unknown');
      return '';
    });

    const result = await service.ensure('/p', feature());

    expect(generate).toHaveBeenCalledWith('/p', { title: 'Fix login' });
    expect(update).toHaveBeenCalledWith('/p', 'f1', { branchName: 'feat/fix-login' });
    expect(git).toHaveBeenCalledWith(
      ['worktree', 'add', '-b', 'feat/fix-login', expect.stringContaining('.worktrees'), 'HEAD'],
      '/p'
    );
    expect(result.branchName).toBe('feat/fix-login');
    expect(result.worktreePath).toContain('.worktrees');
    expect(result.worktreePath).not.toBe('/p');
  });

  it('puts the Issue key of a Jira-linked Feature in the branch name input', async () => {
    generate.mockResolvedValue({ success: true, branchName: 'feat/PBSDE-1-x' });
    await service.ensure(
      '/p',
      feature({
        issueSource: 'jira',
        issueId: '10',
        issueKey: 'PBSDE-1',
        issueUrl: 'u',
        issueType: 'Bug',
      })
    );
    expect(generate).toHaveBeenCalledWith('/p', {
      issueKey: 'PBSDE-1',
      issueType: 'Bug',
      title: 'Fix login',
    });
  });

  it('keeps the branch a Feature already has and reuses its Worktree', async () => {
    find.mockResolvedValue('/p/.worktrees/mine');
    const result = await service.ensure('/p', feature({ branchName: 'mine' }));
    expect(generate).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(result).toEqual({ branchName: 'mine', worktreePath: '/p/.worktrees/mine' });
  });

  it('fails with a clear reason, recorded on the Feature, when no name can be made', async () => {
    generate.mockResolvedValue({ success: false, error: 'bad name', missingIssueKey: false });
    await expect(service.ensure('/p', feature())).rejects.toThrow(
      'Could not name a branch for this Feature: bad name'
    );
    expect(update).toHaveBeenCalledWith('/p', 'f1', {
      error: 'Could not name a branch for this Feature: bad name',
    });
    expect(git).not.toHaveBeenCalled();
  });

  it('fails when the Feature has nothing to name a branch from', async () => {
    await expect(service.ensure('/p', feature({ title: '', description: '' }))).rejects.toThrow(
      /no title/
    );
    expect(generate).not.toHaveBeenCalled();
  });

  it('fails with a clear reason when the Worktree cannot be created', async () => {
    git.mockImplementation(async (args: string[]) => {
      if (args[0] === 'worktree') throw new Error('disk full');
      return '';
    });
    await expect(service.ensure('/p', feature({ branchName: 'x' }))).rejects.toThrow(
      'Could not create a Worktree for branch "x": disk full'
    );
  });
});
