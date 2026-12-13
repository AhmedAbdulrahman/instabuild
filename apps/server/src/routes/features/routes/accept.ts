/**
 * POST /accept endpoint - A person accepts a Needs Review Feature's Run.
 *
 * This is the human action, kept apart from automated verification: accepting never makes a
 * Feature Verified (ADR 0001). The Feature stays in Needs Review, marked accepted, until its
 * pull request is merged; then it is Done (ADR 0004). If the pull request is already merged,
 * it becomes Done right away.
 */

import type { Request, Response } from 'express';
import { FeatureLoader } from '../../../services/feature-loader.js';
import type { PullRequestMergeService } from '../../../services/pull-request-merge-service.js';
import { getErrorMessage, logError } from '../common.js';

export function createAcceptHandler(
  featureLoader: FeatureLoader,
  mergeService: PullRequestMergeService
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
