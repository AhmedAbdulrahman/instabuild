import { describe, it, expect } from 'vitest';
import { findForbiddenTransition, isMemoryEligible } from '@/lib/feature-transitions.js';

describe('findForbiddenTransition', () => {
  it.each(['verified', 'needs_review', 'backlog', 'conflicted'])(
    'refuses a generic update to done from %s (Done needs a Merge)',
    (status) => {
      expect(findForbiddenTransition({ status }, { status: 'done' })?.code).toBe(
        'DONE_REQUIRES_MERGE'
      );
    }
  );

  it('refuses needs_review to verified (a person accepts; only automated Verify makes Verified)', () => {
    expect(findForbiddenTransition({ status: 'needs_review' }, { status: 'verified' })?.code).toBe(
      'NEEDS_REVIEW_NOT_VERIFIABLE'
    );
  });

  it('allows automated Verify from other states', () => {
    expect(findForbiddenTransition({ status: 'in_progress' }, { status: 'verified' })).toBeNull();
  });

  it('allows moving a Needs Review Feature back to the backlog', () => {
    expect(findForbiddenTransition({ status: 'needs_review' }, { status: 'backlog' })).toBeNull();
  });

  it('refuses setting accepted through a generic update, but not re-sending it', () => {
    expect(findForbiddenTransition({ status: 'needs_review' }, { accepted: true })?.code).toBe(
      'ACCEPT_VIA_ACCEPT_ROUTE'
    );
    expect(
      findForbiddenTransition({ status: 'needs_review', accepted: true }, { accepted: true })
    ).toBeNull();
  });

  it('allows archiving and restoring, which never change the state', () => {
    expect(findForbiddenTransition({ status: 'verified' }, { archived: true })).toBeNull();
    expect(findForbiddenTransition({ status: 'verified' }, { archived: false })).toBeNull();
  });
});

describe('isMemoryEligible', () => {
  it('learns from Verified Features', () => {
    expect(isMemoryEligible({ status: 'verified' })).toBe(true);
  });

  it('learns from Features a person accepted', () => {
    expect(isMemoryEligible({ status: 'needs_review', accepted: true })).toBe(true);
  });

  it.each(['needs_review', 'failed', 'interrupted', 'conflicted', 'in_progress', 'backlog'])(
    'does not learn from unchecked work (%s)',
    (status) => {
      expect(isMemoryEligible({ status })).toBe(false);
    }
  );
});
