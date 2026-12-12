import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Credentials, ProjectSettings } from '@instabuild/types';
import {
  JiraClient,
  normalizeJiraSiteUrl,
  buildActiveSprintJql,
} from '@/services/issue-sources/jira/jira-client.js';
import { mapJiraIssue, type JiraRawIssue } from '@/services/issue-sources/jira/jira-mapping.js';
import { JiraIssueSource } from '@/services/issue-sources/jira/jira-issue-source.js';
import { IssueSourceError } from '@/services/issue-sources/issue-source-error.js';

const SITE = 'https://acme.atlassian.net';
const EMAIL = 'dev@acme.test';
const TOKEN = 'secret-token-123';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const adf = (text: string) => ({
  type: 'doc',
  version: 1,
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

function rawIssue(overrides: Partial<JiraRawIssue['fields']> = {}, id = '10001'): JiraRawIssue {
  return {
    id,
    key: `PBSDE-${id}`,
    fields: {
      summary: 'Add login',
      description: adf('Users can log in.'),
      issuetype: { name: 'Story' },
      status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
      labels: ['auth'],
      priority: { name: 'High' },
      created: '2026-12-01T10:00:00.000+0000',
      updated: '2026-12-02T10:00:00.000+0000',
      ...overrides,
    },
  };
}

describe('normalizeJiraSiteUrl', () => {
  it('accepts a bare Jira Cloud host and strips paths', () => {
    expect(normalizeJiraSiteUrl('acme.atlassian.net')).toBe(SITE);
    expect(normalizeJiraSiteUrl(' https://acme.atlassian.net/jira/software/projects/X ')).toBe(
      SITE
    );
  });

  it('rejects non-https and non-Jira-Cloud hosts so the token is never sent elsewhere', () => {
    expect(() => normalizeJiraSiteUrl('http://acme.atlassian.net')).toThrow(IssueSourceError);
    expect(() => normalizeJiraSiteUrl('https://evil.example.com')).toThrow(IssueSourceError);
    expect(() => normalizeJiraSiteUrl('https://acme.atlassian.net.evil.com')).toThrow(
      IssueSourceError
    );
    expect(() => normalizeJiraSiteUrl('')).toThrow(IssueSourceError);
  });
});

describe('buildActiveSprintJql', () => {
  it('limits a project to its active sprint', () => {
    expect(buildActiveSprintJql({ projectKey: 'PBSDE' })).toBe(
      'project = "PBSDE" AND sprint in openSprints() AND sprint not in futureSprints() ORDER BY Rank ASC'
    );
  });

  it('uses the board’s active sprint IDs when given', () => {
    expect(buildActiveSprintJql({ sprintIds: [7, 8], projectKey: 'PBSDE' })).toBe(
      'sprint in (7, 8) AND project = "PBSDE" ORDER BY Rank ASC'
    );
  });

  it('rejects project keys that could inject JQL', () => {
    expect(() => buildActiveSprintJql({ projectKey: 'X" OR 1=1' })).toThrow(IssueSourceError);
  });
});

describe('mapJiraIssue', () => {
  it('maps the Issue link fields and content', () => {
    const issue = mapJiraIssue(rawIssue(), { siteUrl: SITE });
    expect(issue).toMatchObject({
      source: 'jira',
      id: '10001',
      key: 'PBSDE-10001',
      url: `${SITE}/browse/PBSDE-10001`,
      title: 'Add login',
      type: 'Story',
      status: 'In Progress',
      state: 'open',
      description: 'Users can log in.',
      labels: ['auth'],
      priority: 'High',
      updatedAt: '2026-12-02T10:00:00.000+0000',
    });
  });

  it('treats the done status category as closed', () => {
    const issue = mapJiraIssue(
      rawIssue({ status: { name: 'Done', statusCategory: { key: 'done' } } }),
      { siteUrl: SITE }
    );
    expect(issue.state).toBe('closed');
  });

  it('takes Acceptance Criteria from the configured custom field (ADF)', () => {
    const issue = mapJiraIssue(rawIssue({ customfield_10050: adf('Login works with SSO') }), {
      siteUrl: SITE,
      acceptanceCriteriaField: 'customfield_10050',
    });
    expect(issue.acceptanceCriteria).toBe('Login works with SSO');
  });

  it('accepts a plain-text or list custom field', () => {
    expect(
      mapJiraIssue(rawIssue({ customfield_1: 'text AC' }), {
        siteUrl: SITE,
        acceptanceCriteriaField: 'customfield_1',
      }).acceptanceCriteria
    ).toBe('text AC');
    expect(
      mapJiraIssue(rawIssue({ customfield_1: ['a', { value: 'b' }] }), {
        siteUrl: SITE,
        acceptanceCriteriaField: 'customfield_1',
      }).acceptanceCriteria
    ).toBe('- a\n- b');
  });

  it('falls back to the description’s Acceptance Criteria section when the field is empty', () => {
    const description = {
      type: 'doc',
      version: 1,
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Context' }] },
        {
          type: 'heading',
          attrs: { level: 3 },
          content: [{ type: 'text', text: 'Acceptance Criteria' }],
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'it works' }] }],
            },
          ],
        },
      ],
    };
    const issue = mapJiraIssue(rawIssue({ description, customfield_1: null }), {
      siteUrl: SITE,
      acceptanceCriteriaField: 'customfield_1',
    });
    expect(issue.acceptanceCriteria).toBe('- it works');
  });

  it('falls back to the whole description when there is no Acceptance Criteria section', () => {
    const issue = mapJiraIssue(rawIssue(), { siteUrl: SITE });
    expect(issue.acceptanceCriteria).toBe('Users can log in.');
  });

  it('leaves Acceptance Criteria unset when there is no description either', () => {
    const issue = mapJiraIssue(rawIssue({ description: null }), { siteUrl: SITE });
    expect(issue.acceptanceCriteria).toBeUndefined();
    expect(issue.description).toBe('');
  });
});

describe('JiraClient', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let client: JiraClient;

  beforeEach(() => {
    fetchMock = vi.fn();
    client = new JiraClient({
      siteUrl: SITE,
      email: EMAIL,
      apiToken: TOKEN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
  });

  it('authenticates with Basic auth from email and API token', async () => {
    fetchMock.mockResolvedValueOnce(json({ accountId: 'a1', displayName: 'Ada' }));
    await client.getMyself();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${SITE}/rest/api/3/myself`);
    expect(init.headers.Authorization).toBe(
      `Basic ${Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64')}`
    );
  });

  it('maps 401 to an unauthorized error that does not leak the token', async () => {
    fetchMock.mockResolvedValueOnce(json({ errorMessages: ['nope'] }, 401));
    const error = await client.getMyself().catch((e) => e);
    expect(error).toBeInstanceOf(IssueSourceError);
    expect(error.code).toBe('unauthorized');
    expect(error.message).not.toContain(TOKEN);
  });

  it('maps 404 and 429 responses', async () => {
    fetchMock.mockResolvedValueOnce(json({ errorMessages: ['No project'] }, 404));
    await expect(client.getMyself()).rejects.toMatchObject({ code: 'not_found' });
    fetchMock.mockResolvedValueOnce(json({}, 429));
    await expect(client.getMyself()).rejects.toMatchObject({ code: 'rate_limited' });
  });

  it('maps network failures to request_failed', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(client.getMyself()).rejects.toMatchObject({ code: 'request_failed' });
  });

  it('follows nextPageToken when searching', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ issues: [rawIssue({}, '1')], nextPageToken: 'p2' }))
      .mockResolvedValueOnce(json({ issues: [rawIssue({}, '2')], isLast: true }));
    const issues = await client.searchIssues('project = "X"', ['summary']);
    expect(issues.map((i) => i.id)).toEqual(['1', '2']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondBody = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(secondBody).toMatchObject({ jql: 'project = "X"', nextPageToken: 'p2' });
    expect(fetchMock.mock.calls[0][0]).toBe(`${SITE}/rest/api/3/search/jql`);
  });

  it('reads active sprint IDs from a board', async () => {
    fetchMock.mockResolvedValueOnce(json({ values: [{ id: 7 }, { id: 8 }], isLast: true }));
    expect(await client.getActiveSprintIds(42)).toEqual([7, 8]);
    expect(fetchMock.mock.calls[0][0]).toBe(
      `${SITE}/rest/agile/1.0/board/42/sprint?state=active&startAt=0&maxResults=50`
    );
  });
});

describe('JiraIssueSource', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let credentials: Credentials;
  let projectSettings: ProjectSettings;
  let source: JiraIssueSource;
  const ctx = { projectPath: '/projects/app' };

  beforeEach(() => {
    fetchMock = vi.fn();
    credentials = {
      version: 1,
      apiKeys: { anthropic: '', google: '', openai: '', zai: '' },
      jira: { email: EMAIL, apiToken: TOKEN },
    };
    projectSettings = {
      version: 2,
      issueSources: { jira: { siteUrl: SITE, projectKey: 'PBSDE' } },
    };
    source = new JiraIssueSource(
      {
        getCredentials: async () => credentials,
        getProjectSettings: async () => projectSettings,
      },
      fetchMock as unknown as typeof fetch
    );
  });

  it('is not configured without credentials or a site', async () => {
    expect(await source.isConfigured(ctx)).toBe(true);
    credentials.jira = { email: EMAIL, apiToken: '' };
    expect(await source.isConfigured(ctx)).toBe(false);
    credentials.jira = { email: EMAIL, apiToken: TOKEN };
    projectSettings.issueSources = {};
    expect(await source.isConfigured(ctx)).toBe(false);
  });

  it('refuses to list Issues when not configured', async () => {
    projectSettings.issueSources = {};
    await expect(source.listIssues(ctx)).rejects.toMatchObject({ code: 'not_configured' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lists the active sprint of the project', async () => {
    fetchMock.mockResolvedValueOnce(json({ issues: [rawIssue()], isLast: true }));
    const issues = await source.listIssues(ctx);
    expect(issues).toHaveLength(1);
    expect(issues[0].key).toBe('PBSDE-10001');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.jql).toContain('sprint in openSprints()');
    expect(body.fields).toEqual(expect.arrayContaining(['summary', 'description', 'issuetype']));
  });

  it('requests the configured Acceptance Criteria field', async () => {
    projectSettings.issueSources!.jira!.acceptanceCriteriaField = 'customfield_10050';
    fetchMock.mockResolvedValueOnce(json({ issues: [], isLast: true }));
    await source.listIssues(ctx);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.fields).toContain('customfield_10050');
  });

  it('reads the active sprint from a board when one is set', async () => {
    projectSettings.issueSources!.jira = { siteUrl: SITE, boardId: 42 };
    fetchMock
      .mockResolvedValueOnce(json({ values: [{ id: 7 }], isLast: true }))
      .mockResolvedValueOnce(json({ issues: [rawIssue()], isLast: true }));
    const issues = await source.listIssues(ctx);
    expect(issues).toHaveLength(1);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).jql).toBe('sprint in (7) ORDER BY Rank ASC');
  });

  it('returns no Issues when the board has no active sprint', async () => {
    projectSettings.issueSources!.jira = { siteUrl: SITE, boardId: 42 };
    fetchMock.mockResolvedValueOnce(json({ values: [], isLast: true }));
    expect(await source.listIssues(ctx)).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('checks the connection: account and project', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ accountId: 'a1', displayName: 'Ada Lovelace' }))
      .mockResolvedValueOnce(json({ id: '1', key: 'PBSDE', name: 'Platform' }));
    const result = await source.checkConnection(ctx);
    expect(result).toEqual({ ok: true, account: 'Ada Lovelace' });
    expect(fetchMock.mock.calls[1][0]).toBe(`${SITE}/rest/api/3/project/PBSDE`);
  });

  it('reports bad credentials without throwing', async () => {
    fetchMock.mockResolvedValueOnce(json({}, 401));
    const result = await source.checkConnection(ctx);
    expect(result.ok).toBe(false);
    expect(result.code).toBe('unauthorized');
  });

  it('checks unsaved settings and credentials when given', async () => {
    credentials.jira = undefined;
    fetchMock
      .mockResolvedValueOnce(json({ accountId: 'a1', displayName: 'Ada' }))
      .mockResolvedValueOnce(json({ id: 42, name: 'Board' }));
    const result = await source.checkConnectionWith(ctx, {
      settings: { siteUrl: 'other.atlassian.net', boardId: 42 },
      credentials: { email: 'x@y.z', apiToken: 'tok' },
    });
    expect(result.ok).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe('https://other.atlassian.net/rest/api/3/myself');
    expect(fetchMock.mock.calls[1][0]).toBe('https://other.atlassian.net/rest/agile/1.0/board/42');
  });

  it('reports missing credentials as not configured', async () => {
    credentials.jira = undefined;
    const result = await source.checkConnection(ctx);
    expect(result).toMatchObject({ ok: false, code: 'not_configured' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
