/**
 * POST /accept endpoint - A person accepts a Needs Review Feature's Run.
 *
 * This is the human action, kept apart from automated verification: accepting never makes a
 * Feature Verified (ADR 0001). The Feature stays in Needs Review, marked accepted, until its
 * pull request is merged; then it is Done (ADR 0004). If the pull request is already merged,
 * it becomes Done right away.
 *
 * A Feature that ran on the current branch (no branch of its own) never has a pull request: its
 * changes are already on the branch the person chose, so accepting it makes it Done at once.
 */

import type { Request, Response } from 'express';
import type { Feature } from '@instabuild/types';
import { ranOnCurrentBranch } from '@instabuild/types';
import { FeatureLoader } from '../../../services/feature-loader.js';
import type { PullRequestMergeService } from '../../../services/pull-request-merge-service.js';
import { getErrorMessage, logError } from '../common.js';
import { getCurrentBranch } from '../../../lib/git.js';

export interface AcceptHandlerOptions {
  /** Called after accepting made a Feature Done (event, app spec sync) */
  onDone?: (projectPath: string, feature: Feature) => Promise<void> | void;
  /** The Project's checked-out branch; defaults to reading it with git */
  getProjectBranch?: (projectPath: string) => Promise<string | null>;
}

async function readProjectBranch(projectPath: string): Promise<string | null> {
  try {
    return (await getCurrentBranch(projectPath)) || null;
  } catch {
    return null;
  }
}

export function createAcceptHandler(
  featureLoader: FeatureLoader,
  mergeService: PullRequestMergeService,
  options: AcceptHandlerOptions = {}
) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const { projectPath, featureId } = req.body as { projectPath: string; featureId: string };
      if (!projectPath || !featureId) {
        res.status(400).json({ success: false, error: 'projectPath and featureId are required' });
        return;
      }

      const feature = await featureLoader.get(projectPath, featureId);
      if (!feature) {
        res.status(404).json({ success: false, error: `Feature ${featureId} not found` });
        return;
      }
      if (feature.status !== 'needs_review') {
        res.status(409).json({
          success: false,
          code: 'NOT_NEEDS_REVIEW',
          error: 'Only a Feature in Needs Review can be accepted.',
        });
        return;
      }

      // No branch of its own means no pull request will ever exist: accepting finishes it
      const projectBranch = await (options.getProjectBranch ?? readProjectBranch)(projectPath);
      if (ranOnCurrentBranch(feature, projectBranch)) {
        const done = await featureLoader.update(projectPath, featureId, {
          accepted: true,
          acceptedAt: feature.acceptedAt ?? new Date().toISOString(),
          status: 'done',
          archived: feature.archived ?? false,
        });
        await options.onDone?.(projectPath, done);
        res.json({ success: true, feature: done, done: true });
        return;
      }

      if (!feature.accepted) {
        await featureLoader.update(projectPath, featureId, {
          accepted: true,
          acceptedAt: new Date().toISOString(),
        });
      }

      // If the pull request is already merged this moves the Feature to Done now
      await mergeService.sync(projectPath, [featureId]);

      const updated = await featureLoader.get(projectPath, featureId);
      res.json({ success: true, feature: updated, done: updated?.status === 'done' });
    } catch (error) {
      logError(error, 'Accept feature failed');
      res.status(500).json({ success: false, error: getErrorMessage(error) });
    }
  };
}
