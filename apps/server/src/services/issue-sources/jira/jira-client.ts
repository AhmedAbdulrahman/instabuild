/**
 * Minimal Jira Cloud REST client (email + API token, Basic auth).
 *
 * Reads Issues for the Issue source and moves them through their workflow
 * (transitions and comments) for status sync.
 */

import { IssueSourceError } from '../issue-source-error.js';
import type { JiraRawIssue } from './jira-mapping.js';

const DEFAULT_TIMEOUT_MS = 20_000;
const SEARCH_PAGE_SIZE = 100;
const SPRINT_PAGE_SIZE = 50;
/** Stop paging after this many pages so a misbehaving server can't loop us forever */
const MAX_PAGES = 50;

/** Jira Cloud hosts. The API token is only ever sent to these. */
const JIRA_CLOUD_HOST = /^[a-z0-9][a-z0-9-]*\.(atlassian\.net|jira\.com)$/i;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{0,49}$/i;

export interface JiraClientOptions {
  siteUrl: string;
  email: string;
  apiToken: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface JiraMyself {
  accountId: string;
  displayName?: string;
  emailAddress?: string;
}

/**
 * Turn what a person typed into `https://<site>.atlassian.net`.
 * Throws invalid_config for anything that isn't an https Jira Cloud site.
 */
export function normalizeJiraSiteUrl(input: string | undefined): string {
  const trimmed = (input ?? '').trim();
  if (!trimmed) {
    throw new IssueSourceError('invalid_config', 'Jira site URL is required');
  }
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    throw new IssueSourceError('invalid_config', `Not a valid URL: ${trimmed}`);
  }
  if (url.protocol !== 'https:') {
    throw new IssueSourceError('invalid_config', 'Jira site URL must use https');
  }
  if (!JIRA_CLOUD_HOST.test(url.hostname) || url.port) {
    throw new IssueSourceError(
      'invalid_config',
      'Jira site URL must be a Jira Cloud site, e.g. https://your-team.atlassian.net'
    );
  }
  return `https://${url.hostname.toLowerCase()}`;
}

export function assertValidProjectKey(projectKey: string): void {
  if (!PROJECT_KEY.test(projectKey)) {
    throw new IssueSourceError('invalid_config', `Not a valid Jira project key: ${projectKey}`);
  }
}

/** JQL for the Issues in the active sprint (of a board when sprint IDs are given) */
export function buildActiveSprintJql(options: {
  projectKey?: string;
  sprintIds?: number[];
}): string {
  const clauses: string[] = [];
  if (options.sprintIds) {
    const ids = options.sprintIds.filter((id) => Number.isInteger(id) && id > 0);
    clauses.push(`sprint in (${ids.join(', ')})`);
  }
  if (options.projectKey) {
    assertValidProjectKey(options.projectKey);
    clauses.push(`project = "${options.projectKey.toUpperCase()}"`);
  }
  if (!options.sprintIds) {
    clauses.push('sprint in openSprints()', 'sprint not in futureSprints()');
  }
  if (clauses.length === 0) {
    throw new IssueSourceError('invalid_config', 'Set a Jira project key or board');
  }
  return `${clauses.join(' AND ')} ORDER BY Rank ASC`;
}

function describeFailure(status: number, body: unknown): string {
  const messages: string[] = [];
  if (body && typeof body === 'object') {
    const b = body as { errorMessages?: unknown; errors?: unknown; message?: unknown };
    if (Array.isArray(b.errorMessages)) {
      messages.push(...b.errorMessages.filter((m): m is string => typeof m === 'string'));
    }
    if (b.errors && typeof b.errors === 'object') {
      messages.push(
        ...Object.values(b.errors as Record<string, unknown>).filter(
          (m): m is string => typeof m === 'string'
        )
      );
    }
    if (typeof b.message === 'string') messages.push(b.message);
  }
  return messages.length > 0 ? messages.join('; ') : `HTTP ${status}`;
}

export interface JiraTransition {
  id: string;
  name: string;
  /** Status the Issue ends up in */
  to?: { name?: string };
}

export interface JiraIssueStatus {
  /** Current status name, e.g. `In Progress` */
  status: string;
}

/** Atlassian document (ADF) holding one paragraph per line, with bare URLs turned into links */
export function buildCommentBody(text: string): unknown {
  const paragraphs = text.split('\n').map((line) => {
    const content: unknown[] = [];
    let last = 0;
    for (const match of line.matchAll(/https?:\/\/[^\s<>"')]+/g)) {
      if (match.index > last) content.push({ type: 'text', text: line.slice(last, match.index) });
      content.push({
        type: 'text',
        text: match[0],
        marks: [{ type: 'link', attrs: { href: match[0] } }],
      });
      last = match.index + match[0].length;
    }
    if (last < line.length) content.push({ type: 'text', text: line.slice(last) });
    return content.length > 0 ? { type: 'paragraph', content } : { type: 'paragraph' };
  });
  return { type: 'doc', version: 1, content: paragraphs };
}

function assertValidIssueKey(issueKey: string): void {
  if (!/^[A-Z][A-Z0-9_]*-\d+$/i.test(issueKey)) {
    throw new IssueSourceError('invalid_config', `Not a valid Jira issue key: ${issueKey}`);
  }
}

export class JiraClient {
  readonly siteUrl: string;
  private readonly authorization: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: JiraClientOptions) {
    this.siteUrl = normalizeJiraSiteUrl(options.siteUrl);
    this.authorization = `Basic ${Buffer.from(`${options.email}:${options.apiToken}`).toString(
      'base64'
    )}`;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  getMyself(): Promise<JiraMyself> {
    return this.request<JiraMyself>('GET', '/rest/api/3/myself');
  }

  getProject(projectKey: string): Promise<{ id: string; key: string; name?: string }> {
    assertValidProjectKey(projectKey);
    return this.request('GET', `/rest/api/3/project/${encodeURIComponent(projectKey)}`);
  }

  getBoard(boardId: number): Promise<{ id: number; name?: string }> {
    return this.request('GET', `/rest/agile/1.0/board/${boardId}`);
  }

  /** IDs of the board's active sprints (usually one) */
  async getActiveSprintIds(boardId: number): Promise<number[]> {
    const ids: number[] = [];
    let startAt = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await this.request<{
        values?: Array<{ id: number }>;
        isLast?: boolean;
      }>(
        'GET',
        `/rest/agile/1.0/board/${boardId}/sprint?state=active&startAt=${startAt}&maxResults=${SPRINT_PAGE_SIZE}`
      );
      const values = result.values ?? [];
      ids.push(...values.map((s) => s.id));
      if (result.isLast !== false || values.length === 0) break;
      startAt += values.length;
    }
    return ids;
  }

  async getIssueStatus(issueKey: string): Promise<JiraIssueStatus> {
    assertValidIssueKey(issueKey);
    const result = await this.request<{ fields?: { status?: { name?: string } } }>(
      'GET',
      `/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=status`
    );
    return { status: result?.fields?.status?.name ?? '' };
  }

  /** The transitions the Issue can take from its current status */
  async getTransitions(issueKey: string): Promise<JiraTransition[]> {
    assertValidIssueKey(issueKey);
    const result = await this.request<{ transitions?: JiraTransition[] }>(
      'GET',
      `/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions`
    );
    return result?.transitions ?? [];
  }

  async transitionIssue(issueKey: string, transitionId: string): Promise<void> {
    assertValidIssueKey(issueKey);
    await this.request('POST', `/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions`, {
      transition: { id: transitionId },
    });
  }

  async addComment(issueKey: string, text: string): Promise<void> {
    assertValidIssueKey(issueKey);
    await this.request('POST', `/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`, {
      body: buildCommentBody(text),
    });
  }

  /** Run a JQL search (REST v3 /search/jql), following nextPageToken */
  async searchIssues(jql: string, fields: string[]): Promise<JiraRawIssue[]> {
    const issues: JiraRawIssue[] = [];
    let nextPageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await this.request<{
        issues?: JiraRawIssue[];
        nextPageToken?: string;
        isLast?: boolean;
      }>('POST', '/rest/api/3/search/jql', {
        jql,
        fields,
        maxResults: SEARCH_PAGE_SIZE,
        ...(nextPageToken ? { nextPageToken } : {}),
      });
      issues.push(...(result.issues ?? []));
      nextPageToken = result.nextPageToken;
      if (!nextPageToken || result.isLast) break;
    }
    return issues;
  }

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.siteUrl}${path}`, {
        method,
        headers: {
          Authorization: this.authorization,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new IssueSourceError(
        'request_failed',
        `Could not reach Jira at ${this.siteUrl}: ${reason}`
      );
    }

    const text = await response.text();
    let parsed: unknown = undefined;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
    }

    if (response.ok) {
      return parsed as T;
    }

    const detail = describeFailure(response.status, parsed);
    switch (response.status) {
      case 401:
        throw new IssueSourceError(
          'unauthorized',
          'Jira rejected the email or API token',
          response.status
        );
      case 403:
        throw new IssueSourceError(
          'unauthorized',
          `The Jira account is not allowed to do this: ${detail}`,
          response.status
        );
      case 404:
        throw new IssueSourceError('not_found', `Not found in Jira: ${detail}`, response.status);
      case 429:
        throw new IssueSourceError(
          'rate_limited',
          'Jira is rate limiting requests; try again shortly',
          response.status
        );
      default:
        throw new IssueSourceError(
          'request_failed',
          `Jira request failed: ${detail}`,
          response.status
        );
    }
  }
}
