/**
 * Issue sources: GitHub Issues and Jira behind one interface (ADR 0003).
 */

import type { IssueSource, IssueSourceId } from '@instabuild/types';
import { GitHubIssueSource } from './github/github-issue-source.js';
import { JiraIssueSource, type IssueSourceSettingsReader } from './jira/jira-issue-source.js';

export { IssueSourceError, isIssueSourceError } from './issue-source-error.js';
export { IssueImportService } from './issue-import-service.js';
export { GitHubIssueSource } from './github/github-issue-source.js';
export { JiraIssueSource } from './jira/jira-issue-source.js';
export { JiraStatusSyncService } from './jira/jira-status-sync-service.js';
export { createJiraStatusSync, featureChangedNotifier } from './jira/create-jira-status-sync.js';

/**
 * Sources whose Issues are imported onto the board automatically (on Project
 * open and Refresh). GitHub Issues stay a pick-and-create list in their own view.
 */
export const AUTO_IMPORT_SOURCES: readonly IssueSourceId[] = ['jira'];

export function createIssueSources(settings: IssueSourceSettingsReader): IssueSource[] {
  return [new GitHubIssueSource(), new JiraIssueSource(settings)];
}
