/**
 * FeatureWorktreeService - makes sure a Feature has a branch and a Worktree before a Run.
 *
 * ADR 0002: every Feature runs in its own Worktree, never in the Project's main copy.
 * A Feature normally gets its branch when it is created or imported. When a Run starts on
 * one that has none, this service names one from the Project's Branch Pattern (with the
 * Feature's Issue key when it has an Issue), saves it on the Feature and creates the
 * Worktree. When no name can be made, or no Worktree can be created, it throws with a
 * clear reason so the Feature becomes Failed instead of running somewhere else.
 */

import path from 'path';
import type { Feature } from '@instabuild/types';
import { getFeatureBranchIssueRef } from '@instabuild/types';
import { createLogger } from '@instabuild/utils';
import { execGitCommand } from '../lib/git.js';
import * as secureFs from '../lib/secure-fs.js';
import type { BranchNameService } from './branch-name-service.js';
import type { WorktreeResolver } from './worktree-resolver.js';

const logger = createLogger('FeatureWorktree');

/** The part of FeatureLoader this service needs */
export interface FeatureWorktreeFeatureStore {
  update(projectPath: string, featureId: string, updates: Partial<Feature>): Promise<Feature>;
}

/** Where a Feature runs */
export interface FeatureWorktree {
  branchName: string;
  worktreePath: string;
}

/** Makes sure a Feature has a branch and a Worktree; throws a clear reason when it cannot */
export type EnsureFeatureWorktreeFn = (
  projectPath: string,
  feature: Feature
) => Promise<FeatureWorktree>;

/** The Feature's title, or the first line of its description */
function titleFor(feature: Feature): string {
  return (feature.title?.trim() || feature.description?.split('\n')[0]?.trim() || '').slice(0, 80);
}

export class FeatureWorktreeService {
  constructor(
    private readonly branchNames: Pick<BranchNameService, 'generate'>,
    private readonly worktreeResolver: Pick<WorktreeResolver, 'findWorktreeForBranch'>,
    private readonly features: FeatureWorktreeFeatureStore,
    private readonly git: typeof execGitCommand = execGitCommand
  ) {}

  /** Name a branch for the Feature if it has none, and find or create its Worktree */
  async ensure(projectPath: string, feature: Feature): Promise<FeatureWorktree> {
    try {
      const branchName =
        feature.branchName?.trim() || (await this.nameBranch(projectPath, feature));
      const worktreePath = await this.findOrCreateWorktree(projectPath, branchName);
      return { branchName, worktreePath };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      try {
        await this.features.update(projectPath, feature.id, { error: message });
      } catch (saveError) {
        logger.warn(`Could not record the reason on Feature ${feature.id}:`, saveError);
      }
      throw error;
    }
  }

  private async nameBranch(projectPath: string, feature: Feature): Promise<string> {
    const title = titleFor(feature);
    if (!title) {
      throw new Error(
        'This Feature has no branch and no title to name one from. Give it a title and run it again.'
      );
    }
    const named = await this.branchNames.generate(projectPath, {
      ...getFeatureBranchIssueRef(feature),
      title,
    });
    if (!named.success) {
      throw new Error(`Could not name a branch for this Feature: ${named.error}`);
    }
    await this.features.update(projectPath, feature.id, { branchName: named.branchName });
    logger.info(`Named branch "${named.branchName}" for Feature ${feature.id}`);
    return named.branchName;
  }

  private async findOrCreateWorktree(projectPath: string, branchName: string): Promise<string> {
    const existing = await this.worktreeResolver.findWorktreeForBranch(projectPath, branchName);
    if (existing) return existing;

    const worktreesDir = path.join(projectPath, '.worktrees');
    const worktreePath = path.join(worktreesDir, branchName.replace(/[^a-zA-Z0-9_-]/g, '-'));
    try {
      await secureFs.mkdir(worktreesDir, { recursive: true });
      let branchExists = true;
      try {
        await this.git(['rev-parse', '--verify', `refs/heads/${branchName}`], projectPath);
      } catch {
        branchExists = false;
      }
      if (branchExists) {
        await this.git(['worktree', 'add', worktreePath, branchName], projectPath);
      } else {
        await this.git(['worktree', 'add', '-b', branchName, worktreePath, 'HEAD'], projectPath);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Could not create a Worktree for branch "${branchName}": ${reason}`);
    }
    logger.info(`Created Worktree for branch "${branchName}" at ${worktreePath}`);
    return path.resolve(worktreePath);
  }
}
