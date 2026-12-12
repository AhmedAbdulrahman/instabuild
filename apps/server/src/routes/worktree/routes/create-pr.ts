/**
 * POST /create-pr endpoint - Commit changes and create a pull request from a worktree
 */

import type { Request, Response } from 'express';
import { getErrorMessage, logError } from '../common.js';
import type { SettingsService } from '../../../services/settings-service.js';
import type { FeatureLoader } from '../../../services/feature-loader.js';
import type { JiraStatusSyncService } from '../../../services/issue-sources/jira/jira-status-sync-service.js';
import {
  createPullRequest,
  CreatePRError,
  type CreatePRParams,
} from '../../../services/create-pr-service.js';

export function createCreatePRHandler(
  settingsService?: SettingsService,
  featureLoader?: FeatureLoader,
  jiraStatusSync?: JiraStatusSyncService
) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const result = await createPullRequest(req.body as CreatePRParams, {
        settingsService,
        featureLoader,
        jiraStatusSync,
      });
      res.json({ success: true, result });
    } catch (error) {
      if (error instanceof CreatePRError && error.status < 500) {
        res.status(error.status).json({ success: false, error: error.message });
        return;
      }
      logError(error, 'Create PR failed');
      res.status(500).json({
        success: false,
        error: error instanceof CreatePRError ? error.message : getErrorMessage(error),
      });
    }
  };
}
