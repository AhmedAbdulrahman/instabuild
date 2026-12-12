/**
 * POST /worktree/pr-templates endpoint - List the repository's pull request templates
 *
 * Lets the user pick which template to fill when the repository has several
 * (a PULL_REQUEST_TEMPLATE/ folder). The first one is the default.
 */

import type { Request, Response } from 'express';
import { findPRTemplates } from '../../../lib/pr-template.js';
import { getErrorMessage, logError } from '../common.js';

export function createPRTemplatesHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const { worktreePath } = req.body as { worktreePath?: string };
      if (!worktreePath || typeof worktreePath !== 'string') {
        res.status(400).json({ success: false, error: 'worktreePath required' });
        return;
      }

      const templates = await findPRTemplates(worktreePath);
      res.json({
        success: true,
        templates: templates.map(({ id, name }) => ({ id, name })),
      });
    } catch (error) {
      logError(error, 'List PR templates failed');
      res.status(500).json({ success: false, error: getErrorMessage(error) });
    }
  };
}
