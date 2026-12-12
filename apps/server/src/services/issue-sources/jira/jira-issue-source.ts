/**
 * Jira Cloud as an Issue source: the active sprint's Issues, read over REST
 * with the Atlassian account's email and API token (ADR 0003).
 */

import type {
  Credentials,
  Issue,
  IssueSource,
  IssueSourceConnection,
  IssueSourceContext,
  JiraCredentials,
  JiraProjectSettings,
  ProjectSettings,
} from '@instabuild/types';
import { IssueSourceError, isIssueSourceError } from '../issue-source-error.js';
import { JiraClient, buildActiveSprintJql } from './jira-client.js';
import { mapJiraIssue, type JiraRawIssue } from './jira-mapping.js';

const BASE_FIELDS = [
  'summary',
  'description',
  'issuetype',
  'status',
  'labels',
  'priority',
  'created',
  'updated',
];
const CUSTOM_FIELD = /^[A-Za-z0-9_]{1,64}$/;

/** Where the source reads settings and credentials from (SettingsService fits) */
export interface IssueSourceSettingsReader {
  getCredentials(): Promise<Credentials>;
  getProjectSettings(projectPath: string): Promise<ProjectSettings>;
}

interface JiraConfig {
  settings: JiraProjectSettings;
  credentials: JiraCredentials;
}

function hasCredentials(credentials: Partial<JiraCredentials> | undefined): boolean {
  return !!credentials?.email?.trim() && !!credentials?.apiToken?.trim();
}

function hasScope(settings: Partial<JiraProjectSettings> | undefined): boolean {
  return !!settings?.projectKey?.trim() || (settings?.boardId ?? 0) > 0;
}

export class JiraIssueSource implements IssueSource<JiraRawIssue> {
  readonly id = 'jira' as const;
  readonly displayName = 'Jira';

  constructor(
    private readonly settingsReader: IssueSourceSettingsReader,
    private readonly fetchImpl: typeof fetch = globalThis.fetch
  ) {}

  async isConfigured(ctx: IssueSourceContext): Promise<boolean> {
    const config = await this.readConfig(ctx);
    return (
      !!config.settings?.siteUrl?.trim() &&
      hasScope(config.settings) &&
      hasCredentials(config.credentials)
    );
  }

  async checkConnection(ctx: IssueSourceContext): Promise<IssueSourceConnection> {
    return this.checkConnectionWith(ctx, {});
  }

  /**
   * Check settings and credentials as typed in the settings form, before saving.
   * `settings`, when given, replaces the saved Jira settings. Credential fields
   * left empty fall back to the saved ones (the form never shows a saved token).
   */
  async checkConnectionWith(
    ctx: IssueSourceContext,
    overrides: {
      settings?: Partial<JiraProjectSettings>;
      credentials?: Partial<JiraCredentials>;
    }
  ): Promise<IssueSourceConnection> {
    try {
      const saved = await this.readConfig(ctx);
      const settings = overrides.settings ?? saved.settings;
      const credentials = { ...saved.credentials, ...stripEmpty(overrides.credentials) };
      const config = this.requireConfig(settings, credentials);
      const client = this.createClient(config);

      const me = await client.getMyself();
      if (config.settings.boardId) {
        await client.getBoard(config.settings.boardId);
      }
      if (config.settings.projectKey) {
        await client.getProject(config.settings.projectKey);
      }
      return { ok: true, account: me.displayName || me.emailAddress || me.accountId };
    } catch (error) {
      if (isIssueSourceError(error)) {
        return { ok: false, code: error.code, message: error.message };
      }
      throw error;
    }
  }

  async listIssues(ctx: IssueSourceContext): Promise<Issue<JiraRawIssue>[]> {
    const saved = await this.readConfig(ctx);
    const config = this.requireConfig(saved.settings, saved.credentials);
    const client = this.createClient(config);
    const { boardId, projectKey } = config.settings;

    let jql: string;
    if (boardId) {
      const sprintIds = await client.getActiveSprintIds(boardId);
      if (sprintIds.length === 0) return [];
      jql = buildActiveSprintJql({ sprintIds, projectKey: projectKey || undefined });
    } else {
      jql = buildActiveSprintJql({ projectKey });
    }

    const acField = config.settings.acceptanceCriteriaField?.trim() || undefined;
    const fields = acField ? [...BASE_FIELDS, acField] : BASE_FIELDS;
    const rawIssues = await client.searchIssues(jql, fields);
    return rawIssues.map((raw) =>
      mapJiraIssue(raw, { siteUrl: client.siteUrl, acceptanceCriteriaField: acField })
    );
  }

  private async readConfig(ctx: IssueSourceContext): Promise<{
    settings?: Partial<JiraProjectSettings>;
    credentials?: Partial<JiraCredentials>;
  }> {
    const [credentials, projectSettings] = await Promise.all([
      this.settingsReader.getCredentials(),
      this.settingsReader.getProjectSettings(ctx.projectPath),
    ]);
    return { settings: projectSettings.issueSources?.jira, credentials: credentials.jira };
  }

  private requireConfig(
    settings: Partial<JiraProjectSettings> | undefined,
    credentials: Partial<JiraCredentials> | undefined
  ): JiraConfig {
    if (!settings?.siteUrl?.trim() || !hasScope(settings)) {
      throw new IssueSourceError(
        'not_configured',
        'Set the Jira site and a project key or board in Project Settings'
      );
    }
    if (!hasCredentials(credentials)) {
      throw new IssueSourceError(
        'not_configured',
        'Add your Jira email and API token in Project Settings'
      );
    }
    const boardId = settings.boardId ? Number(settings.boardId) : undefined;
    if (boardId !== undefined && (!Number.isInteger(boardId) || boardId <= 0)) {
      throw new IssueSourceError(
        'invalid_config',
        `Not a valid Jira board ID: ${settings.boardId}`
      );
    }
    const acField = settings.acceptanceCriteriaField?.trim();
    if (acField && !CUSTOM_FIELD.test(acField)) {
      throw new IssueSourceError(
        'invalid_config',
        `Not a valid Jira field ID: ${acField} (expected e.g. customfield_10050)`
      );
    }
    return {
      settings: {
        siteUrl: settings.siteUrl,
        projectKey: settings.projectKey?.trim() || undefined,
        boardId,
        acceptanceCriteriaField: acField || undefined,
      },
      credentials: {
        email: credentials!.email!.trim(),
        apiToken: credentials!.apiToken!.trim(),
      },
    };
  }

  private createClient(config: JiraConfig): JiraClient {
    return new JiraClient({
      siteUrl: config.settings.siteUrl,
      email: config.credentials.email,
      apiToken: config.credentials.apiToken,
      fetchImpl: this.fetchImpl,
    });
  }
}

function stripEmpty<T extends object>(value: T | undefined): Partial<T> {
  if (!value) return {};
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined && v !== null && v !== '')
  ) as Partial<T>;
}
