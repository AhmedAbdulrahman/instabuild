/**
 * POST /commit endpoint - Commit changes in a worktree
 *
 * Note: Git repository validation (isGitRepo) is handled by
 * the requireGitRepoOnly middleware in index.ts
 */

import type { Request, Response } from 'express';
import { exec, execFile } from 'child_process';
import { promisify } from 'util';
import { getErrorMessage, logError } from '../common.js';
import { stripAiAttribution } from '../../../lib/ai-attribution.js';
import { STAGE_ALL_ARGS, STATUS_ARGS } from '../../../lib/commit-pathspec.js';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

export function createCommitHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const { worktreePath, message, files } = req.body as {
        worktreePath: string;
        message: string;
        files?: string[];
      };

      if (!worktreePath || !message) {
        res.status(400).json({
          success: false,
          error: 'worktreePath and message required',
        });
        return;
      }

      // A person who picks files commits exactly those files, `.instabuild/` ones included: that
      // is their choice. Only the "commit everything" path, which nobody reviewed file by file,
      // leaves Instabuild's own data (.instabuild/) out.
      const selectedFiles = files ?? [];
      if (selectedFiles.length > 0) {
        // Reset any previously staged changes first
        await execFileAsync('git', ['reset', 'HEAD'], { cwd: worktreePath }).catch(() => {
          // Ignore errors from reset (e.g., if nothing is staged)
        });
        // Stage only the selected files (args array avoids shell injection)
        await execFileAsync('git', ['add', '--', ...selectedFiles], { cwd: worktreePath });
      } else {
        // Nothing picked: commit every change except Instabuild's own data
        const { stdout: status } = await execFileAsync('git', STATUS_ARGS, {
          cwd: worktreePath,
        });
        if (status.trim()) {
          await execFileAsync('git', STAGE_ALL_ARGS, { cwd: worktreePath });
        }
      }

      // Nothing staged means nothing to commit
      const { stdout: staged } = await execFileAsync('git', ['diff', '--cached', '--name-only'], {
        cwd: worktreePath,
      });
      if (!staged.trim()) {
        res.json({
          success: true,
          result: {
            committed: false,
            message: 'No changes to commit',
          },
        });
        return;
      }

      // Create commit (pass message as arg to avoid shell injection)
      await execFileAsync('git', ['commit', '-m', stripAiAttribution(message)], {
        cwd: worktreePath,
      });

      // Get commit hash
      const { stdout: hashOutput } = await execAsync('git rev-parse HEAD', {
        cwd: worktreePath,
      });
      const commitHash = hashOutput.trim().substring(0, 8);

      // Get branch name
      const { stdout: branchOutput } = await execAsync('git rev-parse --abbrev-ref HEAD', {
        cwd: worktreePath,
      });
      const branchName = branchOutput.trim();

      res.json({
        success: true,
        result: {
          committed: true,
          commitHash,
          branch: branchName,
          message,
        },
      });
    } catch (error) {
      logError(error, 'Commit worktree failed');
      res.status(500).json({ success: false, error: getErrorMessage(error) });
    }
  };
}
