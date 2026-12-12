/**
 * Issue source routes
 *
 * - POST /import      { projectPath, source? = 'jira' } -> IssueImportResult
 * - POST /jira/check  { projectPath, settings?, email?, apiToken? } -> IssueSourceConnection
 *
 * Mounted at /api/issue-sources.
 */

import { Router, type Request, type Response } from 'express';
import type { IssueSourceId, JiraProjectSettings } from '@instabuild/types';
import { validatePathParams } from '../../middleware/validate-paths.js';
import { getErrorMessage, logError } from '../../lib/exec-utils.js';
import {
  AUTO_IMPORT_SOURCES,
  JiraIssueSource,
  isIssueSourceError,
  type IssueImportService,
} from '../../services/issue-sources/index.js';
import { httpStatusForIssueSourceError } from '../../services/issue-sources/issue-source-error.js';

export function createImportHandler(importService: IssueImportService) {
  return async (req: Request, res: Response): Promise<void> => {
    const { projectPath, source = 'jira' } = (req.body ?? {}) as {
      projectPath?: string;
      source?: IssueSourceId;
    };
    if (!projectPath) {
      res.status(400).json({ success: false, error: 'projectPath is required' });
      return;
    }
    if (!AUTO_IMPORT_SOURCES.includes(source)) {
      res.status(400).json({ success: false, error: `Cannot import from source: ${source}` });
      return;
    }
    try {
      const result = await importService.importIssues(projectPath, source);
      res.json({ success: true, result });
    } catch (error) {
      if (isIssueSourceError(error)) {
        res
          .status(httpStatusForIssueSourceError(error))
          .json({ success: false, error: error.message, code: error.code });
        return;
      }
      logError(error, 'Issue import failed');
      res.status(500).json({ success: false, error: getErrorMessage(error) });
    }
  };
}

export function createJiraCheckHandler(importService: IssueImportService) {
  return async (req: Request, res: Response): Promise<void> => {
    const { projectPath, settings, email, apiToken } = (req.body ?? {}) as {
      projectPath?: string;
      settings?: Partial<JiraProjectSettings>;
      email?: string;
      apiToken?: string;
    };
    if (!projectPath) {
      res.status(400).json({ success: false, error: 'projectPath is required' });
      return;
    }
    const source = importService.getSource('jira');
    if (!(source instanceof JiraIssueSource)) {
      res.status(500).json({ success: false, error: 'Jira Issue source is not available' });
      return;
    }
    try {
      const connection = await source.checkConnectionWith(
        { projectPath },
        { settings, credentials: { email, apiToken } }
      );
      res.json({ success: true, connection });
    } catch (error) {
      logError(error, 'Jira connection check failed');
      res.status(500).json({ success: false, error: getErrorMessage(error) });
    }
  };
}

export function createIssueSourceRoutes(importService: IssueImportService): Router {
  const router = Router();
  router.post('/import', validatePathParams('projectPath'), createImportHandler(importService));
  router.post(
    '/jira/check',
    validatePathParams('projectPath'),
    createJiraCheckHandler(importService)
  );
  return router;
}
