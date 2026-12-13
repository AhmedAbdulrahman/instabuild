/**
 * POST /verify-feature endpoint - Run automated verification for a feature
 *
 * This is automated Verify only. A Needs Review Feature is never made Verified by it: a
 * person accepts such a Feature through POST /api/features/accept instead (ADR 0001), so
 * Verified always means automated checks passed.
 */

import type { Request, Response } from 'express';
import type { AutoModeServiceCompat } from '../../../services/auto-mode/index.js';
import { FeatureLoader } from '../../../services/feature-loader.js';
import { getErrorMessage, logError } from '../common.js';

export function createVerifyFeatureHandler(
  autoModeService: AutoModeServiceCompat,
  featureLoader: FeatureLoader = new FeatureLoader()
) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const { projectPath, featureId } = req.body as {
        projectPath: string;
        featureId: string;
      };

      if (!projectPath || !featureId) {
        res.status(400).json({
          success: false,
          error: 'projectPath and featureId are required',
        });
        return;
      }

      const feature = await featureLoader.get(projectPath, featureId);
      if (feature?.status === 'needs_review') {
        res.status(409).json({
          success: false,
          code: 'NEEDS_REVIEW_NOT_VERIFIABLE',
          error:
            'A Needs Review Feature cannot become Verified. A person accepts it instead (POST /api/features/accept).',
        });
        return;
      }

      const passes = await autoModeService.verifyFeature(projectPath, featureId);
      res.json({ success: true, passes });
    } catch (error) {
      logError(error, 'Verify feature failed');
      res.status(500).json({ success: false, error: getErrorMessage(error) });
    }
  };
}
