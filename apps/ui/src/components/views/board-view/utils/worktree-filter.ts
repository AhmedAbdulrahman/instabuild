/**
 * Which Features the board shows for the selected Worktree.
 *
 * - The main Worktree (the Project's main branch) shows every Feature: those on the main branch,
 *   those with no branch, and those with their own Worktree/branch.
 * - Any other Worktree shows only the Features on its own branch.
 */

export interface WorktreeSelection {
  /** True when the Project's main Worktree is selected. */
  isMain: boolean;
  /** Branch of the selected Worktree. Only used when a non-main Worktree is selected. */
  branch: string | null;
}

/** Whether a Feature belongs in the board view for the selected Worktree. */
export function featureMatchesWorktreeSelection(
  feature: { branchName?: string | null },
  selection: WorktreeSelection
): boolean {
  if (selection.isMain) return true;
  return !!feature.branchName && feature.branchName === selection.branch;
}

/** Whether a card shows the branch tag: main view, and the Feature has its own branch. */
export function shouldShowBranchTag(
  feature: { branchName?: string | null },
  selection: Pick<WorktreeSelection, 'isMain'>,
  primaryBranch: string | null
): boolean {
  if (!selection.isMain || !feature.branchName) return false;
  return feature.branchName !== primaryBranch;
}

/**
 * Unarchived Feature counts per branch, matching what each view shows: the main branch's count
 * is every unarchived Feature, a Worktree's count is the Features on its own branch.
 */
export function countFeaturesByBranch(
  features: ReadonlyArray<{ branchName?: string | null; archived?: boolean }>,
  primaryBranch: string
): Record<string, number> {
  const counts: Record<string, number> = {};
  let total = 0;
  for (const feature of features) {
    if (feature.archived) continue;
    total += 1;
    if (feature.branchName && feature.branchName !== primaryBranch) {
      counts[feature.branchName] = (counts[feature.branchName] || 0) + 1;
    }
  }
  counts[primaryBranch] = total;
  return counts;
}

/**
 * Whether the main Worktree is the one the Worktree selector shows as selected. That is the case
 * when the main Worktree was chosen (saved path null) and also when the saved path no longer
 * matches any Worktree, because the selector then falls back to the main Worktree. Deciding from
 * the saved path alone would show main as selected while filtering the board like a Worktree.
 */
export function isMainWorktreeSelection(
  selectedWorktree: { isMain: boolean } | undefined | null,
  savedWorktreePath: string | null
): boolean {
  return selectedWorktree ? selectedWorktree.isMain : savedWorktreePath === null;
}
