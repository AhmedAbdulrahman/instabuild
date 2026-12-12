/**
 * BranchNameService - builds Feature branch names from the Project's Branch Pattern.
 *
 * The server is the only place branch names are generated; the UI and agents never
 * build them. The service:
 * - reads the Project's Branch Pattern (detecting and storing an unconfirmed suggestion
 *   the first time a Project needs one),
 * - renders `{type}`, `{key}`, `{slug}` from a plain input,
 * - checks the name against the Project's enforcing rule,
 * - adds a numeric suffix only when the name already exists.
 */

import type {
  BranchNameInput,
  BranchPatternDetection,
  BranchPatternSettings,
} from '@instabuild/types';
import {
  buildBranchName,
  detectBranchPattern,
  pickAvailableBranchName,
  type RepoReader,
} from '@instabuild/git-utils';
import { createLogger } from '@instabuild/utils';
import { execGitCommand } from '../lib/git.js';
import type { SettingsService } from './settings-service.js';

const logger = createLogger('BranchNameService');

export type GenerateBranchNameResult =
  | { success: true; branchName: string }
  | { success: false; error: string; missingIssueKey: boolean; branchName?: string };

/** Dependencies that can be replaced in tests */
export interface BranchNameServiceDeps {
  /** Detect a pattern for a project (defaults to reading the repository) */
  detect?: (projectPathOrReader: string | RepoReader) => Promise<BranchPatternDetection>;
  /** List every existing local and remote branch name (remote prefix stripped) */
  listExistingBranches?: (projectPath: string) => Promise<Set<string>>;
}

/** List local branches and remote branches (without the remote name) */
export async function listExistingBranchNames(projectPath: string): Promise<Set<string>> {
  const names = new Set<string>();
  try {
    const output = await execGitCommand(
      ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes'],
      projectPath
    );
    for (const raw of output.split('\n')) {
      const ref = raw.trim();
      if (ref.startsWith('refs/heads/')) {
        names.add(ref.slice('refs/heads/'.length));
      } else if (ref.startsWith('refs/remotes/')) {
        const rest = ref.slice('refs/remotes/'.length);
        const slash = rest.indexOf('/');
        if (slash !== -1) names.add(rest.slice(slash + 1));
      }
    }
  } catch (error) {
    logger.warn(`Could not list branches in ${projectPath}:`, error);
  }
  return names;
}

export class BranchNameService {
  private readonly detect: (
    projectPathOrReader: string | RepoReader
  ) => Promise<BranchPatternDetection>;
  private readonly listExistingBranches: (projectPath: string) => Promise<Set<string>>;

  constructor(
    private readonly settingsService: SettingsService,
    deps: BranchNameServiceDeps = {}
  ) {
    this.detect = deps.detect ?? detectBranchPattern;
    this.listExistingBranches = deps.listExistingBranches ?? listExistingBranchNames;
  }

  /** Detect a suggestion from the repository without saving it */
  async detectPattern(projectPath: string): Promise<BranchPatternDetection> {
    return this.detect(projectPath);
  }

  /**
   * The Project's Branch Pattern settings. When the Project has none yet, detect one
   * from the repository and store it as an unconfirmed suggestion for the user to confirm.
   */
  async getSettings(projectPath: string): Promise<BranchPatternSettings> {
    const projectSettings = await this.settingsService.getProjectSettings(projectPath);
    if (projectSettings.branchPattern?.pattern) {
      return projectSettings.branchPattern;
    }
    const detection = await this.detect(projectPath);
    logger.info(
      `Detected Branch Pattern "${detection.settings.pattern}" for ${projectPath} (${detection.source})`
    );
    await this.settingsService.updateProjectSettings(projectPath, {
      branchPattern: detection.settings,
    });
    return detection.settings;
  }

  /** Build a validated, unused branch name for a Feature */
  async generate(projectPath: string, input: BranchNameInput): Promise<GenerateBranchNameResult> {
    const settings = await this.getSettings(projectPath);
    const built = buildBranchName(input, settings);
    if (!built.ok) {
      return {
        success: false,
        error: built.error,
        missingIssueKey: built.missingIssueKey,
        branchName: built.branchName,
      };
    }

    const existing = await this.listExistingBranches(projectPath);
    try {
      const branchName = await pickAvailableBranchName(
        built.branchName,
        async (name) => existing.has(name),
        // A keyless name does not satisfy a key-requiring rule (that check is waived), so
        // suffixed candidates cannot be checked against it either
        input.issueKey?.trim() ? settings.enforcingRule : null
      );
      return { success: true, branchName };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        missingIssueKey: false,
      };
    }
  }
}
