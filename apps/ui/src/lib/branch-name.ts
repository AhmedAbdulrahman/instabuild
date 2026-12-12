/**
 * Branch names for Features come from the server, which renders the Project's
 * Branch Pattern (see GLOSSARY: Branch Pattern). The UI never builds them itself.
 */

import type { BranchNameInput } from '@automaker/types';
import { getElectronAPI } from '@/lib/electron';
import { createLogger } from '@automaker/utils/logger';

const logger = createLogger('BranchName');

/** The Issue a Feature is linked to, as plain input for the branch-name renderer */
export interface FeatureIssueRef {
  issueKey?: string;
  issueType?: string;
}

/**
 * The Issue a Feature is linked to today. Features created from a GitHub issue carry
 * the issue number in their id (`issue-<number>-<uuid>`). Other trackers can extend this.
 */
export function getFeatureIssueRef(
  feature: { id?: string; [key: string]: unknown } | null | undefined
): FeatureIssueRef {
  const match = feature?.id?.match(/^issue-(\d+)-/);
  return match ? { issueKey: match[1] } : {};
}

/** Issue type of a GitHub issue, from its labels (`bug`, `type: bug`, `kind/bug`) */
export function getGitHubIssueType(
  labels: Array<{ name: string }> | undefined
): string | undefined {
  const isBug = labels?.some((label) =>
    /^(?:(?:type|kind)\s*[:/]\s*)?bug$/i.test(label.name.trim())
  );
  return isBug ? 'Bug' : undefined;
}

export type RequestBranchNameResult =
  | { ok: true; branchName: string }
  | { ok: false; error: string; missingIssueKey: boolean };

/** Ask the server for a Feature branch name built from the Project's Branch Pattern */
export async function requestBranchName(
  projectPath: string,
  input: BranchNameInput
): Promise<RequestBranchNameResult> {
  try {
    const api = getElectronAPI();
    if (!api?.worktree?.generateBranchName) {
      return { ok: false, error: 'Branch naming is not available', missingIssueKey: false };
    }
    const result = await api.worktree.generateBranchName(projectPath, input);
    if (result.success && result.branchName) {
      return { ok: true, branchName: result.branchName };
    }
    return {
      ok: false,
      error: result.error || 'Could not build a branch name',
      missingIssueKey: Boolean(result.missingIssueKey),
    };
  } catch (error) {
    logger.error('Failed to generate branch name:', error);
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Could not build a branch name',
      missingIssueKey: false,
    };
  }
}
