/**
 * Opens the pull request for a Feature whose Run finished (ADR 0004: Instabuild never merges).
 *
 * Replaces the old pipeline auto-merge. It never throws: a failure is recorded on the Feature
 * (`pullRequest.error`) and the Run's own result stays as it was. Conflicted comes from the pull
 * request's mergeable state on GitHub, not from a local merge.
 */

import { createLogger } from '@instabuild/utils';
import { spawnProcess } from '@instabuild/platform';
import type { Feature, FeaturePullRequest } from '@instabuild/types';
import { execEnv } from '../routes/worktree/common.js';
import type { CreatePRParams, CreatePRResult } from './create-pr-service.js';

const logger = createLogger('RunPullRequest');

/** GitHub computes mergeability lazily, so a fresh PR answers UNKNOWN for a moment */
const MERGEABLE_ATTEMPTS = 4;
const MERGEABLE_DELAY_MS = 2500;

export type PullRequestMergeable = 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';

/** The pull request's mergeable state, from `gh pr view --json mergeable` */
export async function getPullRequestMergeable(
  cwd: string,
  prUrl: string
): Promise<PullRequestMergeable> {
  const result = await spawnProcess({
    command: 'gh',
    args: ['pr', 'view', prUrl, '--json', 'mergeable'],
    cwd,
    env: execEnv,
  });
  if (result.exitCode !== 0) {
    throw new Error(result.stderr || result.stdout || 'gh pr view failed');
  }
  const value = String((JSON.parse(result.stdout) as { mergeable?: string }).mergeable ?? '');
  return value === 'MERGEABLE' || value === 'CONFLICTING' ? value : 'UNKNOWN';
}

export interface RunPullRequestDeps {
  createPullRequest: (params: CreatePRParams) => Promise<CreatePRResult>;
  /** The branch the PR targets: the Project's main branch */
  getBaseBranch: (projectPath: string) => Promise<string | null>;
  getMergeable?: (cwd: string, prUrl: string) => Promise<PullRequestMergeable>;
  /** Store the outcome on the Feature */
  recordPullRequest: (
    projectPath: string,
    featureId: string,
    pullRequest: FeaturePullRequest
  ) => Promise<void>;
  /** Set the Feature's status (used for Conflicted) */
  setStatus: (projectPath: string, featureId: string, status: string) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
}

export interface RunPullRequestOptions {
  projectPath: string;
  feature: Feature;
  worktreePath: string | null;
}

export class RunPullRequestService {
  constructor(private readonly deps: RunPullRequestDeps) {}

  /** Open the pull request for a finished Run. Never throws. */
  async openForFinishedRun(options: RunPullRequestOptions): Promise<void> {
    const { projectPath, feature, worktreePath } = options;
    if (!worktreePath || !feature.branchName) return;

    try {
      const result = await this.deps.createPullRequest({
        worktreePath,
        projectPath,
        baseBranch: (await this.deps.getBaseBranch(projectPath)) ?? undefined,
        commitMessage: commitMessageFor(feature),
        describeChanges: true,
      });

      if (!result.prUrl) {
        const reason =
          result.prError === 'gh_cli_not_available'
            ? 'The GitHub CLI (gh) is not available, so the pull request could not be opened'
            : result.prError || 'The pull request could not be opened';
        await this.record(projectPath, feature.id, { error: reason });
        return;
      }

      await this.record(projectPath, feature.id, { url: result.prUrl, number: result.prNumber });
      await this.markConflictedWhenNotMergeable(
        projectPath,
        feature.id,
        worktreePath,
        result.prUrl
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`Could not open a pull request for Feature ${feature.id}: ${message}`);
      await this.record(projectPath, feature.id, { error: message });
    }
  }

  private async markConflictedWhenNotMergeable(
    projectPath: string,
    featureId: string,
    cwd: string,
    prUrl: string
  ): Promise<void> {
    const getMergeable = this.deps.getMergeable ?? getPullRequestMergeable;
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    try {
      for (let attempt = 1; attempt <= MERGEABLE_ATTEMPTS; attempt++) {
        const state = await getMergeable(cwd, prUrl);
        if (state === 'CONFLICTING') {
          logger.info(
            `Pull request ${prUrl} has conflicts; marking Feature ${featureId} Conflicted`
          );
          await this.deps.setStatus(projectPath, featureId, 'merge_conflict');
          return;
        }
        if (state === 'MERGEABLE') return;
        if (attempt < MERGEABLE_ATTEMPTS) await sleep(MERGEABLE_DELAY_MS);
      }
    } catch (error) {
      // Not knowing the mergeable state is not a failure of the Run or of the pull request
      logger.warn(`Could not read the mergeable state of ${prUrl}: ${String(error)}`);
    }
  }

  private async record(
    projectPath: string,
    featureId: string,
    outcome: Omit<FeaturePullRequest, 'at'>
  ): Promise<void> {
    try {
      await this.deps.recordPullRequest(projectPath, featureId, {
        ...outcome,
        at: new Date().toISOString(),
      });
    } catch (error) {
      logger.warn(`Could not record the pull request on Feature ${featureId}: ${String(error)}`);
    }
  }
}

function commitMessageFor(feature: Feature): string {
  const title =
    feature.title?.trim() || feature.description?.split('\n')[0]?.trim().slice(0, 72) || '';
  return title || `Changes from ${feature.branchName}`;
}
