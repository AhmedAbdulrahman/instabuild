/**
 * @instabuild/git-utils
 * Git operations utilities for Instabuild
 */

// Export command execution utilities
export { execGitCommand } from './exec.js';

// Export types and constants
export {
  BINARY_EXTENSIONS,
  GIT_STATUS_MAP,
  type FileStatus,
  type MergeStateInfo,
} from './types.js';

// Export status utilities
export { isGitRepo, parseGitStatus, detectMergeState, detectMergeCommit } from './status.js';

// Export diff utilities
export {
  generateSyntheticDiffForNewFile,
  appendUntrackedFileDiffs,
  listAllFilesInDirectory,
  generateDiffsForNonGitDirectory,
  getGitRepositoryDiffs,
} from './diff.js';

// Export conflict utilities
export { getConflictFiles } from './conflict.js';

// Export branch utilities
export { getCurrentBranch } from './branch.js';

// Export Branch Pattern utilities
export {
  DEFAULT_BRANCH_PATTERN_SETTINGS,
  slugifyBranchTitle,
  normalizeIssueKey,
  resolveBranchType,
  renderBranchPattern,
  compileBranchNameRule,
  checkBranchNameRule,
  buildBranchName,
  pickAvailableBranchName,
  type BuildBranchNameResult,
} from './branch-pattern.js';
export {
  createRepoReader,
  inferSettingsFromRule,
  inferPatternFromExample,
  inferFromInstructionText,
  inferFromBranchNames,
  extractRegexCandidates,
  detectEnforcingRule,
  detectBranchPattern,
  BRANCH_INSTRUCTION_FILES,
  type RepoReader,
} from './branch-pattern-detect.js';
