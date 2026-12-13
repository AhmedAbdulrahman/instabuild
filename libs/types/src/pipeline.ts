/**
 * Pipeline types for Instabuild custom workflow steps
 */

export interface PipelineStep {
  id: string;
  name: string;
  order: number;
  instructions: string;
  colorClass: string;
  createdAt: string;
  updatedAt: string;
}

export interface PipelineConfig {
  version: 1;
  steps: PipelineStep[];
}

export type PipelineStatus = `pipeline_${string}`;

/**
 * Type guard to check if a status string represents a valid pipeline stage.
 * Requires the 'pipeline_' prefix followed by at least one character.
 */
export function isPipelineStatus(status: string | null | undefined): status is PipelineStatus {
  if (typeof status !== 'string') return false;
  // Require 'pipeline_' prefix with at least one character after it
  const prefix = 'pipeline_';
  return status.startsWith(prefix) && status.length > prefix.length;
}

/**
 * Every status a Feature can be in (ADR 0001, "Feature states tell the truth").
 *
 * - `backlog`: not started. It is Ready (Auto Mode may start it) unless it is Blocked by a
 *   dependency that is not Done. Ready and Blocked are worked out, never stored.
 * - `in_progress` / `pipeline_*`: a Run is underway
 * - `needs_review`: finished without automated verification; a human must confirm
 * - `verified`: automated verification passed
 * - `failed`: the Run ended without a trustworthy result (its own fault); partial work kept
 * - `interrupted`: the Run was stopped from outside (a person, a server restart)
 * - `conflicted`: the feature's pull request cannot be merged (Conflicted)
 * - `done`: confirmed (Verified, or accepted by a human from Needs Review)
 */
export type FeatureStatusWithPipeline =
  | 'backlog'
  | 'conflicted'
  | 'in_progress'
  | 'interrupted'
  | 'failed'
  | 'needs_review'
  | 'verified'
  | 'done'
  | PipelineStatus;

/**
 * Statuses inherited from the original project that ADR 0001 retired, mapped to their replacements.
 * Old feature.json files may still contain these.
 */
const LEGACY_FEATURE_STATUSES: Readonly<Record<string, FeatureStatusWithPipeline>> = {
  waiting_approval: 'needs_review',
  completed: 'done',
  merge_conflict: 'conflicted',
  // Ready is worked out (a Backlog Feature that is not Blocked), never stored
  ready: 'backlog',
};

/**
 * Map a status that may come from an old feature.json to its current name.
 * Current statuses (and unknown values) are returned unchanged.
 */
export function migrateFeatureStatus<T extends string | undefined>(
  status: T
): T | FeatureStatusWithPipeline {
  if (typeof status !== 'string') return status;
  return Object.prototype.hasOwnProperty.call(LEGACY_FEATURE_STATUSES, status)
    ? LEGACY_FEATURE_STATUSES[status]
    : status;
}

/**
 * Rewrite a feature's legacy status in place.
 * @returns true when the status was changed (so the caller can persist it)
 */
export function migrateLegacyFeatureStatus(feature: {
  status?: string;
  archived?: boolean;
}): boolean {
  let changed = false;
  const migrated = migrateFeatureStatus(feature.status);
  if (migrated !== feature.status) {
    feature.status = migrated;
    changed = true;
  }
  // Archive used to be the `done`/`completed` status itself. Before Done meant "Merged",
  // every Done Feature was one that had been archived, so it stays archived. A Feature that
  // became Done through a Merge is saved with an explicit `archived` flag and is left alone.
  if (feature.status === 'done' && feature.archived === undefined) {
    feature.archived = true;
    changed = true;
  }
  return changed;
}

export const PIPELINE_SUMMARY_SEPARATOR = '\n\n---\n\n';
export const PIPELINE_SUMMARY_HEADER_PREFIX = '### ';
