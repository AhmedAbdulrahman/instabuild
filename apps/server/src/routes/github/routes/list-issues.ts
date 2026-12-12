/**
 * POST /list-issues endpoint - List GitHub issues for a project
 *
 * Reads through the GitHub Issue source (services/issue-sources); the
 * response shape is unchanged.
 */

import type { Request, Response } from 'express';
import { getErrorMessage, logError } from './common.js';
import {
  GitHubIssueSource,
  type GitHubIssue,
} from '../../../services/issue-sources/github/github-issue-source.js';
import { isIssueSourceError } from '../../../services/issue-sources/issue-source-error.js';

export type {
  GitHubLabel,
  GitHubAuthor,
  GitHubAssignee,
  LinkedPullRequest,
  GitHubIssue,
} from '../../../services/issue-sources/github/github-issue-source.js';

export interface ListIssuesResult {
  success: boolean;
  openIssues?: GitHubIssue[];
  closedIssues?: GitHubIssue[];
  error?: string;
}

export function createListIssuesHandler(source: GitHubIssueSource = new GitHubIssueSource()) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const { projectPath } = req.body;

      if (!projectPath) {
        res.status(400).json({ success: false, error: 'projectPath is required' });
        return;
      }

      const issues = await source.listIssues({ projectPath });

      res.json({
        success: true,
        openIssues: issues.filter((issue) => issue.state === 'open').map((issue) => issue.raw),
        closedIssues: issues.filter((issue) => issue.state === 'closed').map((issue) => issue.raw),
      });
    } catch (error) {
      if (isIssueSourceError(error) && error.code === 'not_configured') {
        res.status(400).json({ success: false, error: error.message });
        return;
      }
      logError(error, 'List GitHub issues failed');
      res.status(500).json({ success: false, error: getErrorMessage(error) });
    }
  };
}
