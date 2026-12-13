import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Request, Response } from 'express';
import { createImportHandler, createJiraCheckHandler } from '@/routes/issue-sources/index.js';
import { IssueImportService } from '@/services/issue-sources/issue-import-service.js';
import { IssueSourceError } from '@/services/issue-sources/issue-source-error.js';
import { JiraIssueSource } from '@/services/issue-sources/jira/jira-issue-source.js';

function mockRes() {
  const res: Record<string, unknown> = {};
  res.status = vi.fn((code: number) => {
    res.statusCode = code;
    return res;
  });
  res.json = vi.fn((body: unknown) => {
    res.body = body;
    return res;
  });
  return res as unknown as Response & { statusCode?: number; body?: any };
}

describe('issue-sources routes', () => {
  let service: IssueImportService;

  beforeEach(() => {
    service = new IssueImportService({ getAll: vi.fn(), create: vi.fn(), update: vi.fn() }, []);
  });

  it('imports Jira Issues by default', async () => {
    const result = {
      source: 'jira',
      skipped: true,
      total: 0,
      created: [],
      updated: [],
      unchanged: [],
      leftSprint: [],
      returnedToSprint: [],
    };
    vi.spyOn(service, 'importIssues').mockResolvedValue(result as never);
    const res = mockRes();
    await createImportHandler(service)({ body: { projectPath: '/p' } } as Request, res);
    expect(service.importIssues).toHaveBeenCalledWith('/p', 'jira');
    expect(res.body).toEqual({ success: true, result });
  });

  it('does not auto-import GitHub Issues', async () => {
    const res = mockRes();
    await createImportHandler(service)(
      { body: { projectPath: '/p', source: 'github' } } as Request,
      res
    );
    expect(res.statusCode).toBe(400);
  });

  it('maps Issue source errors to HTTP statuses', async () => {
    vi.spyOn(service, 'importIssues').mockRejectedValue(
      new IssueSourceError('unauthorized', 'Jira rejected the email or API token')
    );
    const res = mockRes();
    await createImportHandler(service)({ body: { projectPath: '/p' } } as Request, res);
    // Never 401/403: the UI treats those as "Instabuild session expired" and logs out
    expect(res.statusCode).toBe(502);
    expect(res.body).toEqual({
      success: false,
      error: 'Jira rejected the email or API token',
      code: 'unauthorized',
    });
  });

  it('checks Jira with the form’s unsaved values', async () => {
    const jira = new JiraIssueSource({
      getCredentials: vi.fn(),
      getProjectSettings: vi.fn(),
    } as never);
    const check = vi
      .spyOn(jira, 'checkConnectionWith')
      .mockResolvedValue({ ok: true, account: 'Ada' });
    service = new IssueImportService({ getAll: vi.fn(), create: vi.fn(), update: vi.fn() }, [jira]);
    const res = mockRes();
    await createJiraCheckHandler(service)(
      {
        body: {
          projectPath: '/p',
          settings: { siteUrl: 'acme.atlassian.net', projectKey: 'X' },
          email: 'a@b.c',
          apiToken: 't',
        },
      } as Request,
      res
    );
    expect(check).toHaveBeenCalledWith(
      { projectPath: '/p' },
      {
        settings: { siteUrl: 'acme.atlassian.net', projectKey: 'X' },
        credentials: { email: 'a@b.c', apiToken: 't' },
      }
    );
    expect(res.body).toEqual({ success: true, connection: { ok: true, account: 'Ada' } });
  });
});
