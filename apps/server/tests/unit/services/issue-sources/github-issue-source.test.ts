import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Request, Response } from 'express';
import {
  GitHubIssueSource,
  type GitHubIssueSourceDeps,
} from '@/services/issue-sources/github/github-issue-source.js';
import { createListIssuesHandler } from '@/routes/github/routes/list-issues.js';

const remote = {
  hasGitHubRemote: true,
  remoteUrl: 'https://github.com/acme/app',
  owner: 'acme',
  repo: 'app',
};

function ghIssue(number: number, state: 'OPEN' | 'CLOSED') {
  return {
    number,
    title: `Issue ${number}`,
    state,
    author: { login: 'ada' },
    createdAt: '2026-12-01T00:00:00Z',
    labels: [{ name: 'bug', color: 'red' }],
    url: `https://github.com/acme/app/issues/${number}`,
    body: `Body ${number}`,
    assignees: [],
  };
}

function createDeps(overrides: Partial<GitHubIssueSourceDeps> = {}): GitHubIssueSourceDeps {
  return {
    checkRemote: vi.fn().mockResolvedValue(remote),
    runGh: vi.fn(async (command: string) =>
      command.includes('--state open')
        ? JSON.stringify([ghIssue(1, 'OPEN'), ghIssue(2, 'OPEN')])
        : JSON.stringify([ghIssue(3, 'CLOSED')])
    ),
    graphql: vi.fn().mockResolvedValue({
      data: {
        repository: {
          issue0: {
            number: 1,
            timelineItems: {
              nodes: [
                {
                  source: {
                    number: 9,
                    title: 'Fix 1',
                    state: 'OPEN',
                    url: 'https://github.com/acme/app/pull/9',
                  },
                },
              ],
            },
          },
          issue1: { number: 2, timelineItems: { nodes: [] } },
        },
      },
    }),
    ...overrides,
  };
}

describe('GitHubIssueSource', () => {
  const ctx = { projectPath: '/projects/app' };

  it('lists open then closed Issues, normalised, keeping the gh output as raw', async () => {
    const deps = createDeps();
    const issues = await new GitHubIssueSource(deps).listIssues(ctx);

    expect(issues.map((i) => [i.key, i.state])).toEqual([
      ['1', 'open'],
      ['2', 'open'],
      ['3', 'closed'],
    ]);
    expect(issues[0]).toMatchObject({
      source: 'github',
      id: '1',
      url: 'https://github.com/acme/app/issues/1',
      title: 'Issue 1',
      description: 'Body 1',
      labels: ['bug'],
    });
    expect(issues[0].raw.linkedPRs).toEqual([
      { number: 9, title: 'Fix 1', state: 'open', url: 'https://github.com/acme/app/pull/9' },
    ]);
    expect(issues[1].raw.linkedPRs).toBeUndefined();
  });

  it('runs the same gh commands as before', async () => {
    const deps = createDeps();
    await new GitHubIssueSource(deps).listIssues(ctx);
    expect(deps.runGh).toHaveBeenCalledWith(
      'gh issue list -R acme/app --state open --json number,title,state,author,createdAt,labels,url,body,assignees --limit 100',
      ctx.projectPath
    );
    expect(deps.runGh).toHaveBeenCalledWith(
      'gh issue list -R acme/app --state closed --json number,title,state,author,createdAt,labels,url,body,assignees --limit 50',
      ctx.projectPath
    );
  });

  it('continues without linked PRs when GraphQL fails', async () => {
    const deps = createDeps({ graphql: vi.fn().mockRejectedValue(new Error('boom')) });
    const issues = await new GitHubIssueSource(deps).listIssues(ctx);
    expect(issues).toHaveLength(3);
    expect(issues[0].raw.linkedPRs).toBeUndefined();
  });

  it('is not configured without a GitHub remote', async () => {
    const deps = createDeps({
      checkRemote: vi.fn().mockResolvedValue({ ...remote, hasGitHubRemote: false }),
    });
    const source = new GitHubIssueSource(deps);
    expect(await source.isConfigured(ctx)).toBe(false);
    await expect(source.listIssues(ctx)).rejects.toMatchObject({
      code: 'not_configured',
      message: 'Project does not have a GitHub remote',
    });
    expect(await source.checkConnection(ctx)).toMatchObject({ ok: false, code: 'not_configured' });
  });
});

describe('POST /api/github/issues (through the Issue source)', () => {
  let res: Response & { statusCode?: number; body?: unknown };

  beforeEach(() => {
    const r: Record<string, unknown> = {};
    r.status = vi.fn((code: number) => {
      r.statusCode = code;
      return r;
    });
    r.json = vi.fn((body: unknown) => {
      r.body = body;
      return r;
    });
    res = r as unknown as typeof res;
  });

  it('returns the same response shape as before', async () => {
    const handler = createListIssuesHandler(new GitHubIssueSource(createDeps()));
    await handler({ body: { projectPath: '/projects/app' } } as Request, res);
    const body = res.body as { success: boolean; openIssues: unknown[]; closedIssues: unknown[] };
    expect(body.success).toBe(true);
    expect(body.openIssues).toHaveLength(2);
    expect(body.closedIssues).toEqual([ghIssue(3, 'CLOSED')]);
    expect(body.openIssues[0]).toMatchObject({
      number: 1,
      state: 'OPEN',
      linkedPRs: [{ number: 9 }],
    });
  });

  it('answers 400 without a GitHub remote, as before', async () => {
    const handler = createListIssuesHandler(
      new GitHubIssueSource(
        createDeps({ checkRemote: vi.fn().mockResolvedValue({ hasGitHubRemote: false }) })
      )
    );
    await handler({ body: { projectPath: '/projects/app' } } as Request, res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ success: false, error: 'Project does not have a GitHub remote' });
  });

  it('answers 400 without a projectPath', async () => {
    const handler = createListIssuesHandler(new GitHubIssueSource(createDeps()));
    await handler({ body: {} } as Request, res);
    expect(res.statusCode).toBe(400);
  });

  it('answers 500 when gh fails', async () => {
    const handler = createListIssuesHandler(
      new GitHubIssueSource(createDeps({ runGh: vi.fn().mockRejectedValue(new Error('gh: auth')) }))
    );
    await handler({ body: { projectPath: '/projects/app' } } as Request, res);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'gh: auth' });
  });
});
