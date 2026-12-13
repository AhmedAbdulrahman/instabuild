/**
 * Commit changes and open a pull request from a worktree.
 *
 * Shared by the POST /create-pr endpoint and by the end of a Run (Instabuild never merges, it
 * only opens a pull request). Without a body from the user, the PR fills the repository's PR
 * template (if it has one) with AI, and a Closes line for the linked Issue is added. A body the user
 * wrote is kept as is. A PR that already exists for the branch is returned before any AI call.
 */

import {
  getErrorMessage,
  execAsync,
  execEnv,
  isValidBranchName,
  isValidRemoteName,
  isGhCliAvailable,
} from '../routes/worktree/common.js';
import { execGitCommand } from '../lib/git.js';
import { STAGE_ALL_ARGS, STATUS_ARGS } from '../lib/commit-pathspec.js';
import { explainGhAuthError } from '../lib/gh-auth-error.js';
import { spawnProcess } from '@instabuild/platform';
import { updateWorktreePRInfo } from '../lib/worktree-metadata.js';
import { createLogger } from '@instabuild/utils';
import { validatePRState } from '@instabuild/types';
import { resolvePrTarget } from './pr-service.js';
import type { SettingsService } from './settings-service.js';
import type { FeatureLoader } from './feature-loader.js';
import type { JiraStatusSyncService } from './issue-sources/jira/jira-status-sync-service.js';
import {
  generatePRDescription,
  loadPRDescriptionContext,
  finalizePRBody,
  type PRDescriptionContext,
} from './pr-description-service.js';
import { ensureIssueReferences } from '../lib/pr-description-context.js';
import { stripAiAttribution } from '../lib/ai-attribution.js';

const logger = createLogger('CreatePR');

/** A failure the caller can map to an HTTP status */
export class CreatePRError extends Error {
  constructor(
    message: string,
    readonly status: number = 500
  ) {
    super(message);
    this.name = 'CreatePRError';
  }
}

export interface CreatePRParams {
  worktreePath: string;
  projectPath?: string;
  commitMessage?: string;
  prTitle?: string;
  prBody?: string;
  baseBranch?: string;
  draft?: boolean;
  remote?: string;
  /** Remote to create the PR against (e.g. upstream). If not specified, inferred from repo setup. */
  targetRemote?: string;
  /** PR template to fill when no body is given (id from /pr-templates); '' for none */
  templateId?: string;
  /** With no body and no PR template, still describe what changed with AI (a Run opening its PR) */
  describeChanges?: boolean;
}

export interface CreatePRDeps {
  settingsService?: SettingsService;
  featureLoader?: FeatureLoader;
  jiraStatusSync?: JiraStatusSyncService;
}

export interface CreatePRResult {
  branch: string;
  committed: boolean;
  commitHash: string | null;
  pushed: boolean;
  prUrl: string | null;
  prNumber?: number;
  prCreated: boolean;
  prAlreadyExisted: boolean;
  prError?: string;
  browserUrl?: string;
  ghCliAvailable: boolean;
}

/**
 * The PR title and body. A body the user wrote is kept; otherwise the PR template
 * is filled in, or the plain default is used when the repo has none.
 */
async function resolvePRContent(options: {
  worktreePath: string;
  projectPath: string;
  branchName: string;
  baseBranch: string;
  prTitle?: string;
  prBody?: string;
  templateId?: string;
  describeChanges?: boolean;
  settingsService?: SettingsService;
  featureLoader?: FeatureLoader;
}): Promise<{ title: string; body: string }> {
  const { worktreePath, branchName, prTitle, prBody } = options;
  let title = prTitle || branchName;
  let body = prBody;

  let context: PRDescriptionContext = {};
  try {
    context = await loadPRDescriptionContext({
      worktreePath,
      branchName,
      projectPath: options.projectPath,
      templateId: options.templateId,
      featureLoader: options.featureLoader,
    });
  } catch (error) {
    logger.warn('Could not load PR template or Feature context:', error);
  }

  if (!body && (context.template || options.describeChanges)) {
    try {
      const generated = await generatePRDescription({
        worktreePath,
        baseBranch: options.baseBranch,
        context,
        settingsService: options.settingsService,
      });
      body = generated.body;
      if (!prTitle && generated.title) title = generated.title;
    } catch (error) {
      if (context.template) {
        // Still follow the template, so reviewers get its sections and checklist to fill in
        logger.warn(`Could not fill PR template ${context.template.id}:`, error);
        body = finalizePRBody(context.template.content, context);
      } else {
        logger.warn('Could not describe the changes with AI:', error);
        body = context.feature?.description?.trim() || undefined;
      }
    }
  }

  // A body the user wrote is theirs: the Issue reference is only added to what Instabuild generates
  const generatedBody = ensureIssueReferences(
    body || `Changes from branch ${branchName}`,
    context.issueReference ?? {}
  );
  return { title, body: stripAiAttribution(prBody ? prBody : generatedBody) };
}

interface ExistingPullRequest {
  number: number;
  url: string;
  title?: string;
  state?: string;
  createdAt?: string;
}

/**
 * The PR already open (or merged/closed) for the branch, or null. Searches by head branch,
 * which is more reliable than `gh pr view`. A failed lookup counts as none: creating the PR
 * then reports the "already exists" case itself.
 */
async function findExistingPullRequest(options: {
  worktreePath: string;
  branchName: string;
  headRef: string;
  upstreamRepo: string | null;
}): Promise<ExistingPullRequest | null> {
  const { worktreePath, branchName, headRef, upstreamRepo } = options;
  logger.debug(`Checking for existing PR for branch: ${branchName} (headRef: ${headRef})`);
  try {
    const listArgs = ['pr', 'list'];
    if (upstreamRepo) {
      listArgs.push('--repo', upstreamRepo);
    }
    listArgs.push('--head', headRef, '--json', 'number,title,url,state,createdAt', '--limit', '1');
    logger.debug(`Running: gh ${listArgs.join(' ')}`);
    const listResult = await spawnProcess({
      command: 'gh',
      args: listArgs,
      cwd: worktreePath,
      env: execEnv,
    });
    if (listResult.exitCode !== 0) {
      throw new Error(
        `gh pr list failed (exit code ${listResult.exitCode}): ${listResult.stderr || listResult.stdout}`
      );
    }
    const existingPrs = JSON.parse(listResult.stdout);
    if (Array.isArray(existingPrs) && existingPrs.length > 0) return existingPrs[0];
    logger.debug(`No existing PR found for branch ${branchName}`);
  } catch (listError) {
    logger.debug('gh pr list failed (this is ok, will try to create):', listError);
  }
  return null;
}

/** Move the Jira Issue of each Feature on this branch to In Review */
async function reportPullRequestToJira(
  jiraStatusSync: JiraStatusSyncService,
  featureLoader: FeatureLoader,
  projectPath: string,
  pr: { branchName: string; prUrl: string }
): Promise<void> {
  try {
    const features = await featureLoader.getAll(projectPath);
    for (const feature of features) {
      if (feature.branchName === pr.branchName) {
        await jiraStatusSync.syncStep(projectPath, feature.id, 'inReview', { prUrl: pr.prUrl });
      }
    }
  } catch (error) {
    logger.warn('Could not report the PR to Jira:', error);
  }
}

export async function createPullRequest(
  params: CreatePRParams,
  deps: CreatePRDeps = {}
): Promise<CreatePRResult> {
  const { settingsService, featureLoader, jiraStatusSync } = deps;
  const {
    worktreePath,
    projectPath,
    commitMessage,
    prTitle,
    prBody,
    baseBranch,
    draft,
    remote,
    targetRemote,
    templateId,
    describeChanges,
  } = params;

  if (!worktreePath) {
    throw new CreatePRError('worktreePath required', 400);
  }

  // Use projectPath if provided, otherwise derive from worktreePath
  // For worktrees, projectPath is needed to store metadata in the main project's .instabuild folder
  const effectiveProjectPath = projectPath || worktreePath;

  // Get current branch name
  const { stdout: branchOutput } = await execAsync('git rev-parse --abbrev-ref HEAD', {
    cwd: worktreePath,
    env: execEnv,
  });
  const branchName = branchOutput.trim();

  // Validate branch name for security
  if (!isValidBranchName(branchName)) {
    throw new CreatePRError('Invalid branch name contains unsafe characters', 400);
  }

  // --- Input validation: run all validation before any git write operations ---

  // Validate remote names before use to prevent command injection
  if (remote !== undefined && !isValidRemoteName(remote)) {
    throw new CreatePRError('Invalid remote name contains unsafe characters', 400);
  }
  if (targetRemote !== undefined && !isValidRemoteName(targetRemote)) {
    throw new CreatePRError('Invalid target remote name contains unsafe characters', 400);
  }

  if (templateId !== undefined && typeof templateId !== 'string') {
    throw new CreatePRError('templateId must be a string', 400);
  }

  const pushRemote = remote || 'origin';

  // Instabuild never pushes the base branch (ADR 0004). A Feature that ran on the current
  // branch has no branch of its own, so there is nothing to open a pull request from.
  const base = baseBranch || 'main';
  if (branchName === base) {
    throw new CreatePRError(
      `A pull request needs a Feature branch, but this Feature is on "${base}", the branch it would merge into. ` +
        'Run the Feature in an Auto worktree or on a Custom branch to open a pull request.',
      400
    );
  }

  // Resolve repository URL, fork workflow, and target remote information.
  // This is needed for both the existing PR check and PR creation.
  // Resolve early so validation errors are caught before any writes.
  let repoUrl: string | null = null;
  let upstreamRepo: string | null = null;
  let originOwner: string | null = null;
  try {
    const prTarget = await resolvePrTarget({
      worktreePath,
      pushRemote,
      targetRemote,
    });
    repoUrl = prTarget.repoUrl;
    upstreamRepo = prTarget.upstreamRepo;
    originOwner = prTarget.originOwner;
  } catch (resolveErr) {
    // resolvePrTarget throws for validation errors (unknown targetRemote, missing pushRemote)
    throw new CreatePRError(getErrorMessage(resolveErr), 400);
  }

  // --- Validation complete — proceed with git operations ---

  // Check for uncommitted changes
  logger.debug(`Checking for uncommitted changes in: ${worktreePath}`);
  // Instabuild's own data (.instabuild/) is never a change to commit
  const status = await execGitCommand(STATUS_ARGS, worktreePath, execEnv);
  const hasChanges = status.trim().length > 0;
  logger.debug(`Has uncommitted changes: ${hasChanges}`);
  if (hasChanges) {
    logger.debug(`Changed files:\n${status}`);
  }

  // If there are changes, commit them before creating the PR
  let commitHash: string | null = null;
  if (hasChanges) {
    const message = stripAiAttribution(commitMessage || `Changes from ${branchName}`);
    logger.debug(`Committing changes with message: ${message}`);

    try {
      // Stage all changes
      logger.debug(`Running: git ${STAGE_ALL_ARGS.join(' ')}`);
      await execGitCommand(STAGE_ALL_ARGS, worktreePath, execEnv);

      // Create commit — pass message as a separate arg to avoid shell injection
      logger.debug(`Running: git commit`);
      await execGitCommand(['commit', '-m', message], worktreePath);

      // Get commit hash
      const { stdout: hashOutput } = await execAsync('git rev-parse HEAD', {
        cwd: worktreePath,
        env: execEnv,
      });
      commitHash = hashOutput.trim().substring(0, 8);
      logger.info(`Commit successful: ${commitHash}`);
    } catch (commitErr: unknown) {
      const err = commitErr as { stderr?: string; message?: string };
      const commitError = err.stderr || err.message || 'Commit failed';
      logger.error(`Commit failed: ${commitError}`);

      // Return error immediately - don't proceed with push/PR if commit fails
      throw new CreatePRError(`Failed to commit changes: ${commitError}`, 500);
    }
  }

  // Push the branch to remote (use selected remote or default to 'origin')
  // Uses array-based execGitCommand to avoid shell injection from pushRemote/branchName.
  let pushError: string | null = null;
  try {
    await execGitCommand(['push', pushRemote, branchName], worktreePath, execEnv);
  } catch {
    // If push fails, try with --set-upstream
    try {
      await execGitCommand(
        ['push', '--set-upstream', pushRemote, branchName],
        worktreePath,
        execEnv
      );
    } catch (error2: unknown) {
      // Capture push error for reporting
      const err = error2 as { stderr?: string; message?: string };
      pushError = err.stderr || err.message || 'Push failed';
      logger.error('Push failed:', pushError);
    }
  }

  // If push failed, return error
  if (pushError) {
    throw new CreatePRError(`Failed to push branch: ${pushError}`, 500);
  }

  // Create PR using gh CLI or provide browser fallback
  let prUrl: string | null = null;
  let prError: string | null = null;
  let browserUrl: string | null = null;

  // Check if gh CLI is available (cross-platform)
  const ghCliAvailable = await isGhCliAvailable();

  let prNumber: number | undefined;
  let prAlreadyExisted = false;

  // A PR that already exists for the branch is returned as is. This runs before the
  // description is generated, so reusing a PR never costs an AI call.
  // For forks/cross-remote, the head parameter needs the owner:branch format.
  const headRef = upstreamRepo && originOwner ? `${originOwner}:${branchName}` : branchName;
  if (ghCliAvailable) {
    const existingPr = await findExistingPullRequest({
      worktreePath,
      branchName,
      headRef,
      upstreamRepo,
    });
    if (existingPr) {
      logger.info(`PR already exists for branch ${branchName}: PR #${existingPr.number}`);
      prUrl = existingPr.url;
      prNumber = existingPr.number;
      prAlreadyExisted = true;
      // GitHub CLI returns uppercase states: OPEN, MERGED, CLOSED
      await updateWorktreePRInfo(effectiveProjectPath, branchName, {
        number: existingPr.number,
        url: existingPr.url,
        title: existingPr.title || prTitle || branchName,
        state: validatePRState(existingPr.state),
        createdAt: existingPr.createdAt || new Date().toISOString(),
      });
    }
  }

  let title = prTitle || branchName;
  if (!prUrl) {
    const content = await resolvePRContent({
      worktreePath,
      projectPath: effectiveProjectPath,
      branchName,
      baseBranch: base,
      prTitle,
      prBody,
      templateId,
      describeChanges,
      settingsService,
      featureLoader,
    });
    title = content.title;
    const body = content.body;

    // Construct browser URL for PR creation
    if (repoUrl) {
      const encodedTitle = encodeURIComponent(title);
      const encodedBody = encodeURIComponent(body);
      // Encode base branch and head branch to handle special chars like # or %
      const encodedBase = encodeURIComponent(base);
      const encodedBranch = encodeURIComponent(branchName);

      if (upstreamRepo && originOwner) {
        // Fork workflow (or cross-remote PR): PR to target from push remote
        browserUrl = `https://github.com/${upstreamRepo}/compare/${encodedBase}...${originOwner}:${encodedBranch}?expand=1&title=${encodedTitle}&body=${encodedBody}`;
      } else {
        // Regular repo
        browserUrl = `${repoUrl}/compare/${encodedBase}...${encodedBranch}?expand=1&title=${encodedTitle}&body=${encodedBody}`;
      }
    }

    if (ghCliAvailable) {
      try {
        // Build gh pr create args as an array to avoid shell injection on
        // title/body (backticks, $, \ were unsafe with string interpolation)
        const prArgs = ['pr', 'create', '--base', base];

        // If this is a fork (has upstream remote), specify the repo and head
        if (upstreamRepo && originOwner) {
          // For forks: --repo specifies where to create PR, --head specifies source
          prArgs.push('--repo', upstreamRepo, '--head', `${originOwner}:${branchName}`);
        } else {
          // Not a fork, just specify the head branch
          prArgs.push('--head', branchName);
        }

        prArgs.push('--title', title, '--body', body);
        if (draft) prArgs.push('--draft');

        logger.debug(`Creating PR with args: gh ${prArgs.join(' ')}`);
        const prResult = await spawnProcess({
          command: 'gh',
          args: prArgs,
          cwd: worktreePath,
          env: execEnv,
        });
        if (prResult.exitCode !== 0) {
          throw Object.assign(new Error(prResult.stderr || 'gh pr create failed'), {
            stderr: prResult.stderr,
          });
        }
        prUrl = prResult.stdout.trim();
        logger.info(`PR created: ${prUrl}`);

        // Extract PR number and store metadata for newly created PR
        if (prUrl) {
          const prMatch = prUrl.match(/\/pull\/(\d+)/);
          prNumber = prMatch ? parseInt(prMatch[1], 10) : undefined;

          if (prNumber) {
            try {
              // Note: GitHub doesn't have a 'DRAFT' state - drafts still show as 'OPEN'
              await updateWorktreePRInfo(effectiveProjectPath, branchName, {
                number: prNumber,
                url: prUrl,
                title,
                state: 'OPEN',
                createdAt: new Date().toISOString(),
              });
              logger.debug(`Stored PR info for branch ${branchName}: PR #${prNumber}`);
            } catch (metadataError) {
              logger.error('Failed to store PR metadata:', metadataError);
            }
          }
        }
      } catch (ghError: unknown) {
        // gh CLI failed - check if it's "already exists" error and try to fetch the PR
        const err = ghError as { stderr?: string; message?: string };
        const errorMessage = explainGhAuthError(err.stderr || err.message || 'PR creation failed');
        logger.debug(`gh pr create failed: ${errorMessage}`);

        // If error indicates PR already exists, try to fetch it
        if (errorMessage.toLowerCase().includes('already exists')) {
          logger.debug(`PR already exists error - trying to fetch existing PR`);
          try {
            // Build args as an array to avoid shell injection.
            // When upstreamRepo is set (fork/cross-remote workflow) we must
            // query the upstream repository so we find the correct PR.
            const viewArgs = ['pr', 'view', '--json', 'number,title,url,state,createdAt'];
            if (upstreamRepo) {
              viewArgs.push('--repo', upstreamRepo);
            }
            logger.debug(`Running: gh ${viewArgs.join(' ')}`);
            const viewResult = await spawnProcess({
              command: 'gh',
              args: viewArgs,
              cwd: worktreePath,
              env: execEnv,
            });
            if (viewResult.exitCode !== 0) {
              throw new Error(
                `gh pr view failed (exit code ${viewResult.exitCode}): ${viewResult.stderr || viewResult.stdout}`
              );
            }
            const existingPr = JSON.parse(viewResult.stdout);
            if (existingPr.url) {
              prUrl = existingPr.url;
              prNumber = existingPr.number;
              prAlreadyExisted = true;

              // GitHub CLI returns uppercase states: OPEN, MERGED, CLOSED
              await updateWorktreePRInfo(effectiveProjectPath, branchName, {
                number: existingPr.number,
                url: existingPr.url,
                title: existingPr.title || title,
                state: validatePRState(existingPr.state),
                createdAt: existingPr.createdAt || new Date().toISOString(),
              });
              logger.debug(`Fetched and stored existing PR: #${existingPr.number}`);
            }
          } catch (viewError) {
            logger.error('Failed to fetch existing PR:', viewError);
            prError = errorMessage;
          }
        } else {
          prError = errorMessage;
        }
      }
    } else {
      prError = 'gh_cli_not_available';
    }
  }

  // The PR is open: move the linked Jira Issue to In Review and comment the PR link.
  // Fire and forget; a sync failure is recorded on the Feature, never on the PR creation.
  if (prUrl && jiraStatusSync && featureLoader) {
    void reportPullRequestToJira(jiraStatusSync, featureLoader, effectiveProjectPath, {
      branchName,
      prUrl,
    });
  }

  return {
    branch: branchName,
    committed: hasChanges,
    commitHash,
    pushed: true,
    prUrl,
    prNumber,
    prCreated: !!prUrl,
    prAlreadyExisted,
    prError: prError || undefined,
    browserUrl: browserUrl || undefined,
    ghCliAvailable,
  };
}
