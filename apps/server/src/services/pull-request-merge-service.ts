/**
 * Moves Features to Done when their pull request has been merged (ADR 0001, ADR 0004).
 *
 * Instabuild never merges: a person does, on the host. This service only reads the pull
 * request's state and records it on the Feature. A Feature becomes Done when its pull request
 * is merged AND it is confirmed: Verified by the server, or accepted by a person from Needs
 * Review. A merged pull request alone does not confirm a Needs Review Feature.
 */

import { createLogger } from '@instabuild/utils';
import { spawnProcess } from '@instabuild/platform';
import type { Feature, FeaturePullRequest } from '@instabuild/types';
import { execEnv } from '../routes/worktree/common.js';
import { explainGhAuthError } from '../lib/gh-auth-error.js';

const logger = createLogger('PullRequestMerge');

export interface PullRequestHostState {
  state: 'open' | 'merged' | 'closed';
  mergedAt?: string;
}

/** The pull request's state on the host, from `gh pr view --json state,mergedAt` */
export async function getPullRequestHostState(
  cwd: string,
  prUrl: string
): Promise<PullRequestHostState> {
  const result = await spawnProcess({
    command: 'gh',
    args: ['pr', 'view', prUrl, '--json', 'state,mergedAt'],
    cwd,
    env: execEnv,
  });
  if (result.exitCode !== 0) {
    throw new Error(explainGhAuthError(result.stderr || result.stdout || 'gh pr view failed'));
  }
  const parsed = JSON.parse(result.stdout) as { state?: string; mergedAt?: string | null };
  const state = String(parsed.state ?? '').toUpperCase();
  if (state === 'MERGED') return { state: 'merged', mergedAt: parsed.mergedAt ?? undefined };
  if (state === 'CLOSED') return { state: 'closed' };
  return { state: 'open' };
}

/** Whether a Feature in this condition becomes Done once its pull request is merged */
export function isConfirmedForDone(feature: Pick<Feature, 'status' | 'accepted'>): boolean {
  return feature.status === 'verified' || (feature.status === 'needs_review' && !!feature.accepted);
}

/** Features whose pull request is worth checking: it exists, and Done is still possible */
export function needsMergeCheck(feature: Feature): boolean {
  if (!feature.pullRequest?.url) return false;
  if (feature.status === 'done') return false;
  return (
    feature.status === 'verified' ||
    feature.status === 'needs_review' ||
    feature.status === 'conflicted'
  );
}

/**
 * The changes to save after learning the pull request's state, or null when nothing changed.
 * Pure, so the rules can be tested without GitHub.
 */
export function planAfterPullRequestState(
  feature: Feature,
  host: PullRequestHostState,
  now: string
): Partial<Feature> | null {
  const previous = feature.pullRequest;
  if (!previous) return null;

  const pullRequest: FeaturePullRequest = {
    ...previous,
    state: host.state,
    stateCheckedAt: now,
    ...(host.state === 'merged' ? { mergedAt: host.mergedAt ?? previous.mergedAt ?? now } : {}),
  };

  if (host.state === 'merged' && isConfirmedForDone(feature)) {
    return { pullRequest, status: 'done', archived: feature.archived ?? false };
  }
  // Only rewrite the record when something a person can see changed
  if (previous.state === host.state) return null;
  return { pullRequest };
}

export interface PullRequestMergeDeps {
  getAll: (projectPath: string) => Promise<Feature[]>;
  update: (projectPath: string, featureId: string, updates: Partial<Feature>) => Promise<Feature>;
  getState?: (cwd: string, prUrl: string) => Promise<PullRequestHostState>;
  /** Called after a Feature moved to Done (event, app spec sync) */
  onDone?: (projectPath: string, feature: Feature) => Promise<void> | void;
  now?: () => string;
}

export class PullRequestMergeService {
  constructor(private readonly deps: PullRequestMergeDeps) {}

  /**
   * Check the pull requests of the Project's Features (or just `featureIds`) and move the
   * merged, confirmed ones to Done. Never throws: one unreachable pull request does not stop
   * the others.
   */
  async sync(projectPath: string, featureIds?: string[]): Promise<Feature[]> {
    const getState = this.deps.getState ?? getPullRequestHostState;
    const now = this.deps.now ?? (() => new Date().toISOString());
    const changed: Feature[] = [];

    let features: Feature[];
    try {
      features = await this.deps.getAll(projectPath);
    } catch (error) {
      logger.warn(`Could not read Features to check pull requests: ${String(error)}`);
      return changed;
    }

    for (const feature of features) {
      if (featureIds && !featureIds.includes(feature.id)) continue;
      if (!needsMergeCheck(feature)) continue;
      try {
        const host = await getState(projectPath, feature.pullRequest!.url!);
        const plan = planAfterPullRequestState(feature, host, now());
        if (!plan) continue;
        const updated = await this.deps.update(projectPath, feature.id, plan);
        changed.push(updated);
        if (plan.status === 'done') await this.deps.onDone?.(projectPath, updated);
      } catch (error) {
        logger.warn(`Could not check the pull request of Feature ${feature.id}: ${String(error)}`);
      }
    }
    return changed;
  }
}
