import { describe, it, expect } from 'vitest';
import {
  countFeaturesByBranch,
  featureMatchesWorktreeSelection,
  isMainWorktreeSelection,
  shouldShowBranchTag,
} from '../../../src/components/views/board-view/utils/worktree-filter';

const main = { isMain: true, branch: 'main' };
const worktree = { isMain: false, branch: 'feat/a' };

describe('featureMatchesWorktreeSelection', () => {
  it('shows every Feature in the main view', () => {
    expect(featureMatchesWorktreeSelection({ branchName: 'main' }, main)).toBe(true);
    expect(featureMatchesWorktreeSelection({}, main)).toBe(true);
    expect(featureMatchesWorktreeSelection({ branchName: null }, main)).toBe(true);
    expect(featureMatchesWorktreeSelection({ branchName: 'feat/a' }, main)).toBe(true);
    expect(featureMatchesWorktreeSelection({ branchName: 'feat/b' }, main)).toBe(true);
  });

  it('shows main view Features even before the branch is known', () => {
    expect(
      featureMatchesWorktreeSelection({ branchName: 'feat/a' }, { isMain: true, branch: null })
    ).toBe(true);
  });

  it('shows only the Worktree own Features in a non-main Worktree', () => {
    expect(featureMatchesWorktreeSelection({ branchName: 'feat/a' }, worktree)).toBe(true);
    expect(featureMatchesWorktreeSelection({ branchName: 'feat/b' }, worktree)).toBe(false);
    expect(featureMatchesWorktreeSelection({ branchName: 'main' }, worktree)).toBe(false);
    expect(featureMatchesWorktreeSelection({}, worktree)).toBe(false);
  });
});

describe('shouldShowBranchTag', () => {
  it('tags Features with their own branch in the main view', () => {
    expect(shouldShowBranchTag({ branchName: 'feat/a' }, { isMain: true }, 'main')).toBe(true);
  });

  it('does not tag main-branch or branchless Features', () => {
    expect(shouldShowBranchTag({ branchName: 'main' }, { isMain: true }, 'main')).toBe(false);
    expect(shouldShowBranchTag({}, { isMain: true }, 'main')).toBe(false);
  });

  it('does not tag in a non-main Worktree', () => {
    expect(shouldShowBranchTag({ branchName: 'feat/a' }, { isMain: false }, 'main')).toBe(false);
  });
});

describe('countFeaturesByBranch', () => {
  const features = [
    { branchName: 'main' },
    {},
    { branchName: null },
    { branchName: 'feat/a' },
    { branchName: 'feat/a' },
    { branchName: 'feat/b' },
    { branchName: 'feat/b', archived: true },
  ];

  it('counts every unarchived Feature for main and own Features per Worktree', () => {
    expect(countFeaturesByBranch(features, 'main')).toEqual({
      main: 6,
      'feat/a': 2,
      'feat/b': 1,
    });
  });

  it('matches what each view shows', () => {
    const counts = countFeaturesByBranch(features, 'main');
    const live = features.filter((f) => !f.archived);
    expect(live.filter((f) => featureMatchesWorktreeSelection(f, main))).toHaveLength(counts.main);
    expect(live.filter((f) => featureMatchesWorktreeSelection(f, worktree))).toHaveLength(
      counts['feat/a']
    );
  });

  it('gives an empty project a main count of zero', () => {
    expect(countFeaturesByBranch([], 'main')).toEqual({ main: 0 });
  });
});

describe('isMainWorktreeSelection', () => {
  it('is main when the main Worktree was chosen', () => {
    expect(isMainWorktreeSelection({ isMain: true }, null)).toBe(true);
  });

  it('is main when the saved Worktree no longer matches and the selector falls back to main', () => {
    // The saved path points at a Worktree that is not in the list any more
    expect(isMainWorktreeSelection({ isMain: true }, '/repo/.worktrees/gone')).toBe(true);
  });

  it('is not main when another Worktree is selected', () => {
    expect(isMainWorktreeSelection({ isMain: false }, '/repo/.worktrees/feat-a')).toBe(false);
  });

  it('falls back to the saved path before the Worktree list has loaded', () => {
    expect(isMainWorktreeSelection(undefined, null)).toBe(true);
    expect(isMainWorktreeSelection(undefined, '/repo/.worktrees/feat-a')).toBe(false);
  });
});
