/**
 * Status transitions that no generic update may make (ADR 0001, ADR 0004).
 *
 * - Done means the Feature's pull request was merged, and only the merge check sets it
 *   (Instabuild never merges, so a client cannot declare a Feature Done).
 * - Verified means automated verification passed. A person accepting a Needs Review Feature
 *   goes through the accept route and never makes it Verified.
 */

import type { Feature } from '@instabuild/types';

export type ForbiddenTransitionCode =
  | 'DONE_REQUIRES_MERGE'
  | 'NEEDS_REVIEW_NOT_VERIFIABLE'
  | 'ACCEPT_VIA_ACCEPT_ROUTE';

export interface ForbiddenTransition {
  code: ForbiddenTransitionCode;
  message: string;
}

export function findForbiddenTransition(
  current: Pick<Feature, 'status' | 'accepted'> | undefined,
  updates: Partial<Feature>
): ForbiddenTransition | null {
  const currentStatus = current?.status;
  const next = updates.status;
  if (next === 'done' && currentStatus !== 'done') {
    return {
      code: 'DONE_REQUIRES_MERGE',
      message:
        'A Feature becomes Done only when its pull request is merged. Instabuild never merges; merge the pull request and it will move to Done.',
    };
  }
  if (next === 'verified' && currentStatus === 'needs_review') {
    return {
      code: 'NEEDS_REVIEW_NOT_VERIFIABLE',
      message:
        'A Needs Review Feature cannot become Verified. Verified means automated verification passed; a person accepts a Needs Review Feature instead.',
    };
  }
  if (updates.accepted === true && current?.accepted !== true) {
    return {
      code: 'ACCEPT_VIA_ACCEPT_ROUTE',
      message: 'Accepting a Needs Review Feature goes through the accept route.',
    };
  }
  return null;
}

/**
 * Memory is learned only from Runs whose Feature was Verified, or that a person accepted.
 * Unchecked work must not teach later agents (ADR 0001).
 */
export function isMemoryEligible(feature: Pick<Feature, 'status' | 'accepted'>): boolean {
  return feature.status === 'verified' || feature.accepted === true;
}
