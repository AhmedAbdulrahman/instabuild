/**
 * Branch Pattern endpoints
 *
 * POST /branch-name           - Build a Feature branch name from the Project's Branch Pattern
 * POST /branch-pattern/detect - Detect a Branch Pattern suggestion from the repository
 *
 * The server builds every Feature branch name; the UI and agents never do.
 */

import type { Request, Response } from 'express';
import type { BranchNameInput, BranchPatternSettings } from '@instabuild/types';
import { buildBranchName } from '@instabuild/git-utils';
import type { BranchNameService } from '../../../services/branch-name-service.js';
import { getErrorMessage, logError } from '../common.js';

interface BranchNameRequestBody {
  projectPath?: string;
  title?: string;
  issueKey?: string;
  issueType?: string;
}

function optionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' && value.trim() ? value : undefined;
}

export function createBranchNameHandler(branchNameService: BranchNameService) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const body = req.body as BranchNameRequestBody;
      if (!body.projectPath) {
        res.status(400).json({ success: false, error: 'projectPath is required' });
        return;
      }
      if (typeof body.title !== 'string') {
        res.status(400).json({ success: false, error: 'title is required' });
        return;
      }

      const result = await branchNameService.generate(body.projectPath, {
        title: body.title,
        issueKey: optionalString(body.issueKey),
        issueType: optionalString(body.issueType),
      });
      // A name that fails the Project's rule is a normal outcome, not a server error
      res.json(result);
    } catch (error) {
      logError(error, 'Generate branch name failed');
      res.status(500).json({ success: false, error: getErrorMessage(error) });
    }
  };
}

export function createDetectBranchPatternHandler(branchNameService: BranchNameService) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const { projectPath } = req.body as { projectPath?: string };
      if (!projectPath) {
        res.status(400).json({ success: false, error: 'projectPath is required' });
        return;
      }
      const detection = await branchNameService.detectPattern(projectPath);
      res.json({ success: true, detection });
    } catch (error) {
      logError(error, 'Detect branch pattern failed');
      res.status(500).json({ success: false, error: getErrorMessage(error) });
    }
  };
}

/** Sample Features used to preview a Branch Pattern */
export const BRANCH_PATTERN_PREVIEW_SAMPLES: Array<{ label: string; input: BranchNameInput }> = [
  {
    label: 'Jira Bug',
    input: { issueKey: 'PBSDE-1234', issueType: 'Bug', title: 'Fix login redirect' },
  },
  {
    label: 'GitHub issue',
    input: { issueKey: '123', issueType: 'Feature', title: 'Add dark mode' },
  },
  { label: 'No Issue', input: { title: 'Update onboarding copy' } },
];

export function createPreviewBranchPatternHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const { settings } = req.body as { settings?: BranchPatternSettings };
      if (!settings || typeof settings.pattern !== 'string') {
        res.status(400).json({ success: false, error: 'settings.pattern is required' });
        return;
      }
      const samples = BRANCH_PATTERN_PREVIEW_SAMPLES.map(({ label, input }) => {
        const result = buildBranchName(input, settings);
        return result.ok
          ? { label, input, ok: true, branchName: result.branchName }
          : { label, input, ok: false, branchName: result.branchName, error: result.error };
      });
      res.json({ success: true, samples });
    } catch (error) {
      logError(error, 'Preview branch pattern failed');
      res.status(500).json({ success: false, error: getErrorMessage(error) });
    }
  };
}
