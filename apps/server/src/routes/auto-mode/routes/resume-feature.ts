/**
 * POST /resume-feature endpoint - Resume a feature
 */

import type { Request, Response } from 'express';
import type { AutoModeServiceCompat } from '../../../services/auto-mode/index.js';
import { createLogger } from '@instabuild/utils';
import { FeatureLoader } from '../../../services/feature-loader.js';
import { rejectIfBlocked } from '../../../lib/blocked-feature.js';
import { getErrorMessage, logError } from '../common.js';

const logger = createLogger('AutoMode');

export function createResumeFeatureHandler(
  autoModeService: AutoModeServiceCompat,
  featureLoader: FeatureLoader = new FeatureLoader()
) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const { projectPath, featureId, useWorktrees } = req.body as {
        projectPath: string;
        featureId: string;
        useWorktrees?: boolean;
      };

      if (!projectPath || !featureId) {
        res.status(400).json({
          success: false,
          error: 'projectPath and featureId are required',
        });
        return;
      }

      // A Blocked Feature cannot be started early, whatever the client says.
      if (await rejectIfBlocked(featureLoader, projectPath, featureId, res)) return;

      // Start resume in background
      // Default to false - worktrees should only be used when explicitly enabled
      autoModeService
        .resumeFeature(projectPath, featureId, useWorktrees ?? false)
        .catch((error) => {
          logger.error(`Resume feature ${featureId} error:`, error);
        });

      res.json({ success: true });
    } catch (error) {
      logError(error, 'Resume feature failed');
      res.status(500).json({ success: false, error: getErrorMessage(error) });
    }
  };
}
