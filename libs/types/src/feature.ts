/**
 * Feature types for Instabuild feature management
 */

import type { PlanningMode, ThinkingLevel } from './settings.js';
import type { ReasoningEffort } from './provider.js';
import type { FeatureIssueSync, IssueSourceId } from './issue-source.js';

/**
 * A single entry in the description history
 */
export interface DescriptionHistoryEntry {
  description: string;
  timestamp: string; // ISO date string
  source: 'initial' | 'enhance' | 'edit'; // What triggered this version
  enhancementMode?: 'improve' | 'technical' | 'simplify' | 'acceptance' | 'ux-reviewer'; // Only for 'enhance' source
}

/**
 * The server's own test run for a Feature (ADR 0001, #14). It decides Verified;
 * the Agent's `<verification>` report is kept only as extra information.
 */
export interface ServerVerification {
  /** passed: Verified. Anything else sends the Feature to Needs Review. */
  outcome: 'passed' | 'failed' | 'timed_out' | 'error' | 'no_command';
  /** The command that ran (absent when there was none) */
  command?: string;
  /** 'configured' = the Project's testCommand setting; 'detected' = guessed from the repo */
  commandSource?: 'configured' | 'detected';
  /** False for a detected command nobody has confirmed in Project Settings */
  commandConfirmed?: boolean;
  exitCode?: number | null;
  durationMs?: number;
  /** Last part of the combined stdout/stderr, so a person can see why it failed */
  outputTail?: string;
  /** Why the Feature is not Verified (absent when it passed) */
  reason?: string;
  /** What the Agent reported, for information only */
  agentReport?: 'passed' | 'failed' | 'missing';
  ranAt: string; // ISO timestamp
}

export interface FeatureImagePath {
  id: string;
  path: string;
  filename: string;
  mimeType: string;
  [key: string]: unknown;
}

export interface FeatureTextFilePath {
  id: string;
  path: string;
  filename: string;
  mimeType: string;
  content: string; // Text content of the file
  [key: string]: unknown;
}

/**
 * A parsed task extracted from a spec/plan
 * Used for spec and full planning modes to track individual task progress
 */
export interface ParsedTask {
  /** Task ID, e.g., "T001" */
  id: string;
  /** Task description, e.g., "Create user model" */
  description: string;
  /** Optional file path for the task, e.g., "src/models/user.ts" */
  filePath?: string;
  /** Optional phase name for full mode, e.g., "Phase 1: Foundation" */
  phase?: string;
  /** Task execution status */
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  /** Optional task summary, e.g., "Created User model with email and password fields" */
  summary?: string;
}

/**
 * Plan specification status for feature planning modes
 * Tracks the plan generation and approval workflow
 */
export interface PlanSpec {
  /** Current status of the plan */
  status: 'pending' | 'generating' | 'generated' | 'approved' | 'rejected';
  /** The actual spec/plan markdown content */
  content?: string;
  /** Version number for tracking plan revisions */
  version: number;
  /** ISO timestamp when the spec was generated */
  generatedAt?: string;
  /** ISO timestamp when the spec was approved */
  approvedAt?: string;
  /** True if user has reviewed the spec */
  reviewedByUser: boolean;
  /** Number of completed tasks */
  tasksCompleted?: number;
  /** Total number of tasks in the spec */
  tasksTotal?: number;
  /** ID of the task currently being worked on */
  currentTaskId?: string;
  /** Parsed tasks from the spec content */
  tasks?: ParsedTask[];
}

export interface Feature {
  id: string;
  title?: string;
  titleGenerating?: boolean;
  category: string;
  description: string;
  passes?: boolean;
  priority?: number;
  status?: string;
  dependencies?: string[];
  spec?: string;
  model?: string;
  imagePaths?: Array<string | FeatureImagePath | { path: string; [key: string]: unknown }>;
  textFilePaths?: FeatureTextFilePath[];
  // Branch info - worktree path is derived at runtime from branchName
  branchName?: string | null; // Name of the feature branch (undefined/null = use current worktree)
  skipTests?: boolean;
  serverVerification?: ServerVerification; // Result of the server's own test run (#14)
  excludedPipelineSteps?: string[]; // Array of pipeline step IDs to skip for this feature
  thinkingLevel?: ThinkingLevel;
  reasoningEffort?: ReasoningEffort;
  providerId?: string;
  planningMode?: PlanningMode;
  requirePlanApproval?: boolean;
  planSpec?: PlanSpec;
  error?: string;
  summary?: string;
  createdAt?: string; // ISO timestamp when feature was created
  startedAt?: string;
  descriptionHistory?: DescriptionHistoryEntry[]; // History of description changes
  /** Conditions the Feature must meet to count as finished (markdown); what verification checks against */
  acceptanceCriteria?: string;
  // Link to the Issue this Feature was created from (see FeatureIssueLink in issue-source.ts).
  // The tracker owns the Issue's content; these fields are never written back to it.
  issueSource?: IssueSourceId;
  issueId?: string;
  /** Issue key as the tracker writes it (e.g. `PBSDE-1234`); `{key}` in the Branch Pattern */
  issueKey?: string;
  issueUrl?: string;
  /** Tracker issue type (e.g. `Story`, `Bug`) */
  issueType?: string;
  /** Tracker's last-updated timestamp when the Issue was last imported; used to detect changes */
  issueUpdatedAt?: string;
  /** True while the Issue is no longer in the Jira active sprint; the Feature itself is never moved or removed */
  issueLeftSprint?: boolean;
  /** ISO time the import first noticed the Issue had left the sprint */
  issueLeftSprintAt?: string;
  /** Progress reported to the linked Jira Issue (In Progress, In Review, Done) and the last failure */
  issueSync?: FeatureIssueSync;
  /** The pull request Instabuild opened when the Run finished, or why it could not (ADR 0004) */
  pullRequest?: FeaturePullRequest;
  /**
   * Archived is a condition, not a state: the Feature is hidden from the board and keeps
   * whatever state it had. Restoring clears it and changes nothing else.
   */
  archived?: boolean;
  /** ISO timestamp when the Feature was archived */
  archivedAt?: string;
  /** A person accepted this Needs Review Feature's Run (never sets Verified). It becomes Done once its pull request is merged. */
  accepted?: boolean;
  /** ISO timestamp when a person accepted the Run */
  acceptedAt?: string;
  [key: string]: unknown; // Keep catch-all for extensibility
}

/** The pull request opened for a finished Run */
export interface FeaturePullRequest {
  url?: string;
  number?: number;
  /** Why opening the pull request failed; the Run itself still finished */
  error?: string;
  /** ISO timestamp of the attempt */
  at: string;
  /** The pull request's state on the host, as last checked (ADR 0004: only a person merges) */
  state?: 'open' | 'merged' | 'closed';
  /** ISO timestamp when the host last reported the pull request's state */
  stateCheckedAt?: string;
  /** ISO timestamp when the pull request was merged */
  mergedAt?: string;
}

/**
 * Export format for a feature, used when exporting features to share or backup
 */
export interface FeatureExport {
  /** Export format version for compatibility checking */
  version: string;
  /** The feature data being exported */
  feature: Feature;
  /** ISO date string when the export was created */
  exportedAt: string;
  /** Optional identifier of who/what performed the export */
  exportedBy?: string;
  /** Additional metadata about the export context */
  metadata?: {
    projectName?: string;
    projectPath?: string;
    branch?: string;
    [key: string]: unknown;
  };
}

/**
 * Options for importing a feature
 */
export interface FeatureImport {
  /** The feature data to import (can be raw Feature or wrapped FeatureExport) */
  data: Feature | FeatureExport;
  /** Whether to overwrite an existing feature with the same ID */
  overwrite?: boolean;
  /** Whether to preserve the original branchName or ignore it */
  preserveBranchInfo?: boolean;
  /** Optional new ID to assign (if not provided, uses the feature's existing ID) */
  newId?: string;
  /** Optional new category to assign */
  targetCategory?: string;
}

/**
 * Result of a feature import operation
 */
export interface FeatureImportResult {
  /** Whether the import was successful */
  success: boolean;
  /** The ID of the imported feature */
  featureId?: string;
  /** ISO date string when the import was completed */
  importedAt: string;
  /** Non-fatal warnings encountered during import */
  warnings?: string[];
  /** Errors that caused import failure */
  errors?: string[];
  /** Whether an existing feature was overwritten */
  wasOverwritten?: boolean;
}

/** Branches Instabuild never opens a pull request from: they are what pull requests merge into */
const BASE_BRANCH_NAMES = ['main', 'master'];

/**
 * Whether a Feature ran on the Project's own checkout instead of a branch of its own.
 * Such a Feature has nothing to open a pull request from: its changes are already on the
 * branch the person chose. That is the case when the Feature has no `branchName` at all, or
 * its `branchName` is the Project's current branch or a base branch (main/master), which is
 * what "current branch" work mode stores. A Feature that already has a pull request never counts.
 */
export function ranOnCurrentBranch(
  feature: Pick<Feature, 'branchName' | 'pullRequest'>,
  currentBranch?: string | null
): boolean {
  if (feature.pullRequest?.url) return false;
  const branch = feature.branchName?.trim();
  if (!branch) return true;
  return branch === currentBranch || BASE_BRANCH_NAMES.includes(branch);
}
