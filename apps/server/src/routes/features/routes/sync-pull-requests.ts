/**
 * POST /sync-pull-requests endpoint - Check the Features' pull requests and move merged,
 * confirmed Features to Done. Instabuild never merges; it only learns that a person did.
 */

import type { Request, Response } from 'express';
import type { PullRequestMergeService } from '../../../services/pull-request-merge-service.js';
import { getErrorMessage, logError } from '../common.js';

export function createSyncPullRequestsHandler(mergeService: PullRequestMergeService) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const { projectPath, featureIds } = req.body as {
        projectPath: string;
        featureIds?: string[];
      };
      if (!projectPath) {
        res.status(400).json({ success: false, error: 'projectPath is required' });
        return;
      }
      const features = await mergeService.sync(
        projectPath,
        Array.isArray(featureIds) ? featureIds : undefined
      );
      res.json({
        success: true,
        features,
        doneCount: features.filter((f) => f.status === 'done').length,
      });
    } catch (error) {
      logError(error, 'Sync pull requests failed');
      res.status(500).json({ success: false, error: getErrorMessage(error) });
    }
  };
}
