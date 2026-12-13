import type { Feature } from '@instabuild/types';
import { ranOnCurrentBranch } from '@instabuild/types';

/**
 * Done means the Feature's pull request was merged (ADR 0001, ADR 0004). Instabuild never
 * merges, so no button can make a Feature Done by itself: "Mark done" is only available once
 * the pull request is known to be merged, and the server checks it again.
 *
 * The exception is a Feature that ran on the current branch: it has no branch of its own, so no
 * pull request can exist, and accepting it makes it Done.
 */

export const DONE_NEEDS_MERGE_REASON =
  'Done needs the pull request to be merged. Instabuild never merges: merge it on GitHub and this Feature moves to Done.';

export const DONE_NEEDS_PULL_REQUEST_REASON =
  'Done needs a merged pull request, and no pull request was opened for this Feature.';

export const DONE_ON_CURRENT_BRANCH_REASON =
  'This Feature ran on the current branch, so it has no pull request. Accept it to make it Done.';

/** Why "Mark done" is unavailable for this Feature, or null when it is available */
export function getMarkDoneBlockedReason(
  feature: Pick<Feature, 'status' | 'pullRequest' | 'branchName'>
): string | null {
  if (feature.pullRequest?.state === 'merged') return null;
  if (ranOnCurrentBranch(feature)) return DONE_ON_CURRENT_BRANCH_REASON;
  if (!feature.pullRequest?.url) return DONE_NEEDS_PULL_REQUEST_REASON;
  return DONE_NEEDS_MERGE_REASON;
}

/** A Needs Review Feature a person accepted; it is Done once its pull request is merged */
export function isAcceptedAwaitingMerge(feature: Pick<Feature, 'status' | 'accepted'>): boolean {
  return feature.status === 'needs_review' && feature.accepted === true;
}
