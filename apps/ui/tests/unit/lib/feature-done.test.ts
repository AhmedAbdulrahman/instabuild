import { describe, it, expect } from 'vitest';
import type { Feature } from '@instabuild/types';
import {
  DONE_NEEDS_MERGE_REASON,
  DONE_ON_CURRENT_BRANCH_REASON,
  DONE_NEEDS_PULL_REQUEST_REASON,
  getMarkDoneBlockedReason,
  isAcceptedAwaitingMerge,
} from '../../../src/lib/feature-done';

describe('getMarkDoneBlockedReason', () => {
  it('blocks "Mark done" and says why while the pull request is open', () => {
    const feature = {
      status: 'verified',
      pullRequest: { url: 'https://github.com/o/r/pull/1', state: 'open', at: 'x' },
    } as Feature;
    expect(getMarkDoneBlockedReason(feature)).toBe(DONE_NEEDS_MERGE_REASON);
  });

  it('blocks it when the pull request state was never checked', () => {
    const feature = {
      status: 'verified',
      pullRequest: { url: 'https://github.com/o/r/pull/1', at: 'x' },
    } as Feature;
    expect(getMarkDoneBlockedReason(feature)).toBe(DONE_NEEDS_MERGE_REASON);
  });

  it('blocks it with its own reason when no pull request was opened', () => {
    expect(
      getMarkDoneBlockedReason({ status: 'verified', branchName: 'feature/x' } as Feature)
    ).toBe(DONE_NEEDS_PULL_REQUEST_REASON);
  });

  it('says to accept a Feature that ran on the current branch, which has no pull request', () => {
    expect(getMarkDoneBlockedReason({ status: 'needs_review' } as Feature)).toBe(
      DONE_ON_CURRENT_BRANCH_REASON
    );
    expect(
      getMarkDoneBlockedReason({ status: 'needs_review', branchName: 'main' } as Feature)
    ).toBe(DONE_ON_CURRENT_BRANCH_REASON);
  });

  it('allows it only once the pull request is merged', () => {
    const feature = {
      status: 'verified',
      pullRequest: { url: 'https://github.com/o/r/pull/1', state: 'merged', at: 'x' },
    } as Feature;
    expect(getMarkDoneBlockedReason(feature)).toBeNull();
  });
});

describe('isAcceptedAwaitingMerge', () => {
  it('is true only for an accepted Needs Review Feature', () => {
    expect(isAcceptedAwaitingMerge({ status: 'needs_review', accepted: true } as Feature)).toBe(
      true
    );
    expect(isAcceptedAwaitingMerge({ status: 'needs_review' } as Feature)).toBe(false);
    expect(isAcceptedAwaitingMerge({ status: 'verified', accepted: true } as Feature)).toBe(false);
  });
});
