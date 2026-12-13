/**
 * Import Issues from an Issue source as Features linked to them.
 *
 * Idempotent: a Feature is matched to its Issue by (source, Issue ID), and new
 * Features get a deterministic ID, so importing again never duplicates and,
 * when nothing changed in the tracker, writes nothing (the same board).
 *
 * The tracker owns an Issue's content. When the tracker reports the Issue
 * changed since the last import, the Feature's title, description and
 * Acceptance Criteria are refreshed from it; local edits are kept until then.
 * Nothing is ever written back to the tracker, and a Feature's own state
 * (status, model, branch...) is never touched by an import.
 */

import type {
  BranchNameInput,
  Feature,
  Issue,
  IssueImportResult,
  IssueSource,
  IssueSourceId,
} from '@instabuild/types';
import { getIssueFeatureId } from '@instabuild/types';
import { createLogger } from '@instabuild/utils';

const logger = createLogger('IssueImport');

/** The part of FeatureLoader the import needs */
export interface IssueImportFeatureStore {
  getAll(projectPath: string): Promise<Feature[]>;
  create(projectPath: string, featureData: Partial<Feature>): Promise<Feature>;
  update(projectPath: string, featureId: string, updates: Partial<Feature>): Promise<Feature>;
}

/** Names a branch for a Feature from the Project's Branch Pattern (the server's BranchNameService) */
export type IssueImportBranchNamer = (
  projectPath: string,
  input: BranchNameInput
) => Promise<{ success: true; branchName: string } | { success: false; error: string }>;

/** Feature priority (1 high, 2 medium, 3 low) from a tracker priority name */
export function featurePriorityFromIssue(priority: string | undefined): number {
  const name = (priority ?? '').toLowerCase();
  if (/(highest|high|critical|blocker|urgent)/.test(name)) return 1;
  if (/(lowest|low|minor|trivial)/.test(name)) return 3;
  return 2;
}

/** Fields of a Feature that come from its Issue */
function issueFields(issue: Issue): Partial<Feature> {
  return {
    title: issue.title,
    description: issue.description.trim() || issue.title,
    acceptanceCriteria: issue.acceptanceCriteria?.trim() || undefined,
    issueSource: issue.source,
    issueId: issue.id,
    issueKey: issue.key,
    issueUrl: issue.url,
    issueType: issue.type,
    issueUpdatedAt: issue.updatedAt,
  };
}

/** A finished Feature (`completed` is the legacy name of `done`); a closed sprint drops these Issues naturally */
function isDone(feature: Feature): boolean {
  return feature.status === 'done' || feature.status === 'completed';
}

/** Link fields are always kept current; content only when the tracker changed it */
const LINK_KEYS = ['issueKey', 'issueUrl', 'issueType'] as const;
const CONTENT_KEYS = ['title', 'description', 'acceptanceCriteria', 'issueUpdatedAt'] as const;

function diff(feature: Feature, issue: Issue): Partial<Feature> {
  const fresh = issueFields(issue);
  const changedInTracker = !!issue.updatedAt && feature.issueUpdatedAt !== issue.updatedAt;
  const keys: readonly (keyof Feature)[] = changedInTracker
    ? [...LINK_KEYS, ...CONTENT_KEYS]
    : LINK_KEYS;
  const patch: Partial<Feature> = {};
  for (const key of keys) {
    if (fresh[key] !== feature[key]) {
      patch[key] = fresh[key];
    }
  }
  return patch;
}

export class IssueImportService {
  private readonly sources = new Map<IssueSourceId, IssueSource>();
  private readonly running = new Map<string, Promise<IssueImportResult>>();

  constructor(
    private readonly features: IssueImportFeatureStore,
    sources: IssueSource[],
    /** When given, every imported Feature gets a branch named from the Branch Pattern */
    private readonly nameBranch?: IssueImportBranchNamer
  ) {
    for (const source of sources) {
      this.sources.set(source.id, source);
    }
  }

  getSource(sourceId: IssueSourceId): IssueSource | undefined {
    return this.sources.get(sourceId);
  }

  /**
   * Import the source's Issues for the Project. Concurrent calls for the same
   * Project and source share one run, so they can't race into duplicates.
   */
  importIssues(projectPath: string, sourceId: IssueSourceId): Promise<IssueImportResult> {
    const lockKey = `${projectPath}\u0000${sourceId}`;
    const inFlight = this.running.get(lockKey);
    if (inFlight) return inFlight;

    const run = this.runImport(projectPath, sourceId).finally(() => {
      this.running.delete(lockKey);
    });
    this.running.set(lockKey, run);
    return run;
  }

  /** A branch name for the Issue's Feature, or undefined when none can be made (a Run then retries) */
  private async branchFor(projectPath: string, issue: Issue): Promise<string | undefined> {
    if (!this.nameBranch) return undefined;
    try {
      const named = await this.nameBranch(projectPath, {
        issueKey: issue.key,
        issueType: issue.type,
        title: issue.title,
      });
      if (named.success) return named.branchName;
      logger.warn(`Could not name a branch for ${issue.key}: ${named.error}`);
    } catch (error) {
      logger.warn(`Could not name a branch for ${issue.key}:`, error);
    }
    return undefined;
  }

  private async runImport(
    projectPath: string,
    sourceId: IssueSourceId
  ): Promise<IssueImportResult> {
    const source = this.sources.get(sourceId);
    if (!source) {
      throw new Error(`Unknown Issue source: ${sourceId}`);
    }

    const result: IssueImportResult = {
      source: sourceId,
      skipped: false,
      total: 0,
      created: [],
      updated: [],
      unchanged: [],
      leftSprint: [],
      returnedToSprint: [],
    };

    const ctx = { projectPath };
    if (!(await source.isConfigured(ctx))) {
      return { ...result, skipped: true };
    }

    const issues = await source.listIssues(ctx);
    result.total = issues.length;

    const existing = await this.features.getAll(projectPath);
    const byIssue = new Map<string, Feature>();
    for (const feature of existing) {
      if (feature.issueSource === sourceId && typeof feature.issueId === 'string') {
        byIssue.set(feature.issueId, feature);
      }
    }
    const existingIds = new Set(existing.map((f) => f.id));

    const seenIssueIds = new Set(issues.map((issue) => issue.id));

    for (const issue of issues) {
      const linked =
        byIssue.get(issue.id) ??
        existing.find((f) => f.id === getIssueFeatureId(sourceId, issue.id));

      if (linked) {
        const patch = diff(linked, issue);
        // An imported Feature always has a branch; one it already has is never replaced
        if (!linked.branchName?.trim()) {
          const branchName = await this.branchFor(projectPath, issue);
          if (branchName) patch.branchName = branchName;
        }
        if (linked.issueLeftSprint || linked.issueLeftSprintAt) {
          // The Issue is back in the active sprint
          patch.issueLeftSprint = undefined;
          patch.issueLeftSprintAt = undefined;
          result.returnedToSprint.push(linked.id);
        }
        if (Object.keys(patch).length === 0) {
          result.unchanged.push(linked.id);
        } else {
          await this.features.update(projectPath, linked.id, patch);
          result.updated.push(linked.id);
        }
        continue;
      }

      const id = getIssueFeatureId(sourceId, issue.id);
      if (existingIds.has(id)) {
        // Same Issue listed twice by the tracker; already handled above
        continue;
      }
      const branchName = await this.branchFor(projectPath, issue);
      await this.features.create(projectPath, {
        id,
        ...issueFields(issue),
        ...(branchName ? { branchName } : {}),
        category: `From ${source.displayName}`,
        status: 'backlog',
        passes: false,
        priority: featurePriorityFromIssue(issue.priority),
        dependencies: [],
      });
      existingIds.add(id);
      result.created.push(id);
    }

    // An Issue the tracker no longer lists is out of the active sprint: flag its Feature, never
    // move or remove it. Features not linked to this source are not touched.
    for (const feature of existing) {
      if (
        feature.issueSource !== sourceId ||
        typeof feature.issueId !== 'string' ||
        seenIssueIds.has(feature.issueId)
      ) {
        continue;
      }
      if (isDone(feature)) {
        // Never flag a Done Feature; clear a flag it already carries
        if (feature.issueLeftSprint || feature.issueLeftSprintAt) {
          await this.features.update(projectPath, feature.id, {
            issueLeftSprint: undefined,
            issueLeftSprintAt: undefined,
          });
        }
        continue;
      }
      if (feature.issueLeftSprint) continue;
      await this.features.update(projectPath, feature.id, {
        issueLeftSprint: true,
        issueLeftSprintAt: new Date().toISOString(),
      });
      result.leftSprint.push(feature.id);
    }

    logger.info(
      `Imported ${sourceId} Issues for ${projectPath}: ${result.created.length} created, ` +
        `${result.updated.length} updated, ${result.unchanged.length} unchanged`
    );
    return result;
  }
}
