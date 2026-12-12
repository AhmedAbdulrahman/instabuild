/**
 * Report a Feature's progress to its linked Jira Issue (ADR 0003: REST, from the server).
 *
 * - A Run starts            -> the Project's "In Progress" transition
 * - The Feature's PR opens  -> the "In Review" transition, plus a comment with the PR link
 * - The PR is merged        -> the "Done" transition (an opened PR is not a Merge)
 *
 * Each step is reported once; it is recorded on the Feature (`issueSync`). A failure is
 * recorded on the Feature too (`issueSync.error`) so it shows on the board, and is never
 * thrown: syncing must not fail a Run or a PR creation.
 */

import type {
  Feature,
  IssueSyncStep,
  FeatureIssueSync,
  JiraCredentials,
  JiraProjectSettings,
} from '@instabuild/types';
import { getFeatureIssueLink, resolveJiraTransitionName } from '@instabuild/types';
import { createLogger } from '@instabuild/utils';
import { IssueSourceError, isIssueSourceError } from '../issue-source-error.js';
import { JiraClient } from './jira-client.js';
import type { IssueSourceSettingsReader } from './jira-issue-source.js';

const logger = createLogger('JiraStatusSync');

/** The part of FeatureLoader the sync needs */
export interface JiraSyncFeatureStore {
  get(projectPath: string, featureId: string): Promise<Feature | null>;
  getAll(projectPath: string): Promise<Feature[]>;
  update(projectPath: string, featureId: string, updates: Partial<Feature>): Promise<Feature>;
}

export interface JiraSyncOptions {
  /** The pull request's URL; commented on the Issue when it moves to In Review */
  prUrl?: string;
}

/** Pull request state as the server tracks it (GitHub CLI: OPEN, MERGED, CLOSED) */
export interface BranchPullRequest {
  state: string;
}

/** How long a failed Done is left alone before the next refresh tries again */
const RETRY_AFTER_MS = 5 * 60 * 1000;

const STEP_LABEL: Record<IssueSyncStep, string> = {
  inProgress: 'In Progress',
  inReview: 'In Review',
  done: 'Done',
};

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export class JiraStatusSyncService {
  /** Syncs of one Feature run one after another, so two triggers never double-report a step */
  private readonly queues = new Map<string, Promise<void>>();

  constructor(
    private readonly settingsReader: IssueSourceSettingsReader,
    private readonly features: JiraSyncFeatureStore,
    private readonly options: {
      fetchImpl?: typeof fetch;
      /** Called after a Feature's sync state changed, so connected UIs can reload it */
      onFeatureChanged?: (projectPath: string, feature: Feature) => void;
    } = {}
  ) {}

  /**
   * Report a step for a Feature. Does nothing for Features without a Jira Issue and for
   * steps already reported. Never throws.
   */
  syncStep(
    projectPath: string,
    featureId: string,
    step: IssueSyncStep,
    options: JiraSyncOptions = {}
  ): Promise<void> {
    const key = `${projectPath}::${featureId}`;
    const previous = this.queues.get(key) ?? Promise.resolve();
    const next = previous.then(() => this.runStep(projectPath, featureId, step, options));
    this.queues.set(key, next);
    void next.finally(() => {
      if (this.queues.get(key) === next) this.queues.delete(key);
    });
    return next;
  }

  /**
   * Check the pull requests the server knows about and report the merged ones as Done.
   * Called whenever the server refreshes PR state from GitHub (board Refresh, worktree list).
   * Only Jira-linked Features not yet Done on a MERGED branch cost a Jira call, and a failed
   * attempt is not retried for RETRY_AFTER_MS, so frequent polling cannot hammer Jira.
   */
  async syncMergedPullRequests(
    projectPath: string,
    pullRequests: ReadonlyMap<string, BranchPullRequest>
  ): Promise<void> {
    let features: Feature[];
    try {
      features = await this.features.getAll(projectPath);
    } catch (error) {
      logger.warn(`Could not read Features for Jira sync: ${String(error)}`);
      return;
    }
    for (const feature of features) {
      if (!feature.branchName || feature.issueSync?.done) continue;
      if (getFeatureIssueLink(feature)?.issueSource !== 'jira') continue;
      const pr = pullRequests.get(feature.branchName);
      if (pr?.state.toUpperCase() !== 'MERGED') continue;
      const failure = feature.issueSync?.error;
      if (failure?.step === 'done' && Date.now() - Date.parse(failure.at) < RETRY_AFTER_MS)
        continue;
      await this.syncStep(projectPath, feature.id, 'done');
    }
  }

  private async runStep(
    projectPath: string,
    featureId: string,
    step: IssueSyncStep,
    options: JiraSyncOptions
  ): Promise<void> {
    try {
      const feature = await this.features.get(projectPath, featureId);
      if (!feature) return;
      const link = getFeatureIssueLink(feature);
      if (!link || link.issueSource !== 'jira') return;
      if (feature.issueSync?.[step]) return;

      try {
        await this.transition(projectPath, link.issueKey, step);
      } catch (error) {
        await this.recordFailure(projectPath, featureId, step, this.describe(error, link.issueKey));
        return;
      }
      await this.recordSuccess(projectPath, featureId, step);

      if (step === 'inReview' && options.prUrl) {
        try {
          const client = await this.createClient(projectPath);
          await client.client.addComment(
            link.issueKey,
            `Instabuild opened a pull request for this Issue:\n${options.prUrl}`
          );
        } catch (error) {
          await this.recordFailure(
            projectPath,
            featureId,
            step,
            `${link.issueKey} moved to In Review, but the pull request link could not be added as a comment: ${this.describe(error, link.issueKey)}`
          );
        }
      }
    } catch (error) {
      // Never let a sync problem escape: it must not fail the Run or the PR creation
      logger.error(`Jira sync of ${featureId} (${step}) failed unexpectedly:`, error);
    }
  }

  private async transition(
    projectPath: string,
    issueKey: string,
    step: IssueSyncStep
  ): Promise<void> {
    const { client, settings } = await this.createClient(projectPath);
    const wanted = resolveJiraTransitionName(settings.transitions, step);

    const { status } = await client.getIssueStatus(issueKey);
    if (status && sameName(status, wanted)) return; // already there

    const transitions = await client.getTransitions(issueKey);
    const match =
      transitions.find((t) => sameName(t.name, wanted)) ??
      transitions.find((t) => t.to?.name && sameName(t.to.name, wanted));
    if (!match) {
      const available = transitions.map((t) => `"${t.name}"`).join(', ') || 'none';
      throw new IssueSourceError(
        'not_found',
        `Jira has no "${wanted}" transition for ${issueKey} (now "${status || 'unknown'}"; available: ${available}). ` +
          `Set the board's name for ${STEP_LABEL[step]} in Project Settings > Jira.`
      );
    }
    await client.transitionIssue(issueKey, match.id);
  }

  private async createClient(
    projectPath: string
  ): Promise<{ client: JiraClient; settings: JiraProjectSettings }> {
    const [credentials, projectSettings] = await Promise.all([
      this.settingsReader.getCredentials(),
      this.settingsReader.getProjectSettings(projectPath),
    ]);
    const settings = projectSettings.issueSources?.jira;
    const jira: Partial<JiraCredentials> | undefined = credentials.jira;
    if (!settings?.siteUrl?.trim() || !jira?.email?.trim() || !jira?.apiToken?.trim()) {
      throw new IssueSourceError(
        'not_configured',
        'Jira is not set up for this Project; add the site, email and API token in Project Settings > Jira'
      );
    }
    return {
      settings,
      client: new JiraClient({
        siteUrl: settings.siteUrl,
        email: jira.email.trim(),
        apiToken: jira.apiToken.trim(),
        fetchImpl: this.options.fetchImpl,
      }),
    };
  }

  private describe(error: unknown, issueKey: string): string {
    if (isIssueSourceError(error)) {
      return error.code === 'not_found' && error.status === 404
        ? `Jira could not find ${issueKey}: ${error.message}`
        : error.message;
    }
    return error instanceof Error ? error.message : String(error);
  }

  private async recordSuccess(
    projectPath: string,
    featureId: string,
    step: IssueSyncStep
  ): Promise<void> {
    await this.writeSync(projectPath, featureId, (sync) => {
      const { error: _cleared, ...rest } = sync;
      return { ...rest, [step]: new Date().toISOString() };
    });
  }

  private async recordFailure(
    projectPath: string,
    featureId: string,
    step: IssueSyncStep,
    message: string
  ): Promise<void> {
    logger.warn(`Jira sync of ${featureId} (${step}) failed: ${message}`);
    await this.writeSync(projectPath, featureId, (sync) => ({
      ...sync,
      error: { step, message, at: new Date().toISOString() },
    }));
  }

  private async writeSync(
    projectPath: string,
    featureId: string,
    change: (sync: FeatureIssueSync) => FeatureIssueSync
  ): Promise<void> {
    const feature = await this.features.get(projectPath, featureId);
    if (!feature) return;
    const updated = await this.features.update(projectPath, featureId, {
      issueSync: change(feature.issueSync ?? {}),
    });
    this.options.onFeatureChanged?.(projectPath, updated);
  }
}
