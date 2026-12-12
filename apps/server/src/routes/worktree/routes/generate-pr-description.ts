/**
 * POST /worktree/generate-pr-description endpoint - Generate an AI PR description from git diff
 *
 * Uses the configured model (via phaseModels.commitMessageModel) to generate a pull request
 * title and description from the branch's changes compared to the base branch.
 * When the repository has a PR template, the description fills it in, using the Feature's
 * verification notes and Acceptance Criteria and referencing its linked Issue.
 * Defaults to Claude Haiku for speed.
 */

import type { Request, Response } from 'express';
import { existsSync } from 'fs';
import { join } from 'path';
import { createLogger } from '@instabuild/utils';
import type { SettingsService } from '../../../services/settings-service.js';
import type { FeatureLoader } from '../../../services/feature-loader.js';
import {
  collectBranchChanges,
  generatePRDescription,
  loadPRDescriptionContext,
  NoChangesError,
} from '../../../services/pr-description-service.js';
import { getErrorMessage, logError } from '../common.js';

const logger = createLogger('GeneratePRDescription');

interface GeneratePRDescriptionRequestBody {
  worktreePath: string;
  baseBranch?: string;
  /** Main project path, used to find the Feature on this branch */
  projectPath?: string;
  /** PR template to fill (id from /pr-templates); omit for the default, '' for none */
  templateId?: string;
}

interface GeneratePRDescriptionSuccessResponse {
  success: true;
  title: string;
  body: string;
  /** The template that was filled, if any */
  templateId?: string;
}

interface GeneratePRDescriptionErrorResponse {
  success: false;
  error: string;
}

export function createGeneratePRDescriptionHandler(
  settingsService?: SettingsService,
  featureLoader?: FeatureLoader
): (req: Request, res: Response) => Promise<void> {
  return async (req: Request, res: Response): Promise<void> => {
    const fail = (status: number, error: string) => {
      const response: GeneratePRDescriptionErrorResponse = { success: false, error };
      res.status(status).json(response);
    };

    try {
      const { worktreePath, baseBranch, projectPath, templateId } =
        req.body as GeneratePRDescriptionRequestBody;

      if (!worktreePath || typeof worktreePath !== 'string') {
        fail(400, 'worktreePath is required and must be a string');
        return;
      }

      // Validate that the directory exists
      if (!existsSync(worktreePath)) {
        fail(400, 'worktreePath does not exist');
        return;
      }

      // Validate that it's a git repository
      if (!existsSync(join(worktreePath, '.git'))) {
        fail(400, 'worktreePath is not a git repository');
        return;
      }

      // Validate baseBranch to allow only safe branch name characters
      if (baseBranch !== undefined && !/^[\w.\-/]+$/.test(baseBranch)) {
        fail(400, 'baseBranch contains invalid characters');
        return;
      }

      if (projectPath !== undefined && typeof projectPath !== 'string') {
        fail(400, 'projectPath must be a string');
        return;
      }
      if (templateId !== undefined && typeof templateId !== 'string') {
        fail(400, 'templateId must be a string');
        return;
      }

      logger.info(`Generating PR description for worktree: ${worktreePath}`);

      const changes = await collectBranchChanges(worktreePath, baseBranch);
      const context = await loadPRDescriptionContext({
        worktreePath,
        branchName: changes.branchName,
        projectPath,
        templateId,
        featureLoader,
      });

      const { title, body } = await generatePRDescription({
        worktreePath,
        baseBranch,
        context,
        settingsService,
        changes,
      });

      const response: GeneratePRDescriptionSuccessResponse = {
        success: true,
        title,
        body,
        templateId: context.template?.id,
      };
      res.json(response);
    } catch (error) {
      if (error instanceof NoChangesError) {
        fail(400, error.message);
        return;
      }
      logError(error, 'Generate PR description failed');
      fail(500, getErrorMessage(error));
    }
  };
}
