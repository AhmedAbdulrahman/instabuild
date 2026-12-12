import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Credentials, Feature, ProjectSettings } from '@instabuild/types';
import {
  JiraStatusSyncService,
  type JiraSyncFeatureStore,
} from '@/services/issue-sources/jira/jira-status-sync-service.js';
import { buildCommentBody } from '@/services/issue-sources/jira/jira-client.js';

const SITE = 'https://acme.atlassian.net';
const PROJECT = '/proj';

function json(body: unknown, status = 200): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** A fake Jira: tracks the Issue's status and the calls made to it. Never a real network. */
function fakeJira(options: {
  status?: string;
  transitions?: Array<{ id: string; name: string; to?: { name: string } }>;
  failComment?: boolean;
  failStatus?: number;
}) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname, body });
    if (options.failStatus) return json({ errorMessages: ['boom'] }, options.failStatus);
    if (method === 'GET' && url.pathname.endsWith('/transitions')) {
      return json({ transitions: options.transitions ?? [] });
    }
    if (method === 'GET') return json({ fields: { status: { name: options.status ?? 'To Do' } } });
    if (url.pathname.endsWith('/comment')) {
      return options.failComment ? json({ errorMessages: ['no comment'] }, 400) : json({}, 201);
    }
    return json(undefined, 204);
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

function makeFeature(overrides: Partial<Feature> = {}): Feature {
  return {
    id: 'issue-jira-10001',
    category: 'Jira',
    description: 'Add login',
    branchName: 'feature/PBSDE-1-add-login',
    issueSource: 'jira',
    issueId: '10001',
    issueKey: 'PBSDE-1',
    issueUrl: `${SITE}/browse/PBSDE-1`,
    ...overrides,
  };
}

function setup(feature: Feature | Feature[], jira: ReturnType<typeof fakeJira>, jiraSettings = {}) {
  const store = new Map((Array.isArray(feature) ? feature : [feature]).map((f) => [f.id, f]));
  const features: JiraSyncFeatureStore = {
    get: vi.fn(async (_p, id) => store.get(id) ?? null),
    getAll: vi.fn(async () => [...store.values()]),
    update: vi.fn(async (_p, id, updates) => {
      const next = { ...store.get(id)!, ...updates };
      store.set(id, next);
      return next;
    }),
  };
  const settings = {
    getCredentials: async () =>
      ({ jira: { email: 'dev@acme.test', apiToken: 'secret-xyz-123' } }) as unknown as Credentials,
    getProjectSettings: async () =>
      ({
        issueSources: { jira: { siteUrl: SITE, projectKey: 'PBSDE', ...jiraSettings } },
      }) as unknown as ProjectSettings,
  };
  const onFeatureChanged = vi.fn();
  const service = new JiraStatusSyncService(settings, features, {
    fetchImpl: jira.fetchImpl,
    onFeatureChanged,
  });
  return { service, store, features, onFeatureChanged };
}

const posts = (jira: ReturnType<typeof fakeJira>) => jira.calls.filter((c) => c.method === 'POST');

describe('JiraStatusSyncService', () => {
  let jira: ReturnType<typeof fakeJira>;

  beforeEach(() => {
    jira = fakeJira({
      status: 'To Do',
      transitions: [
        { id: '11', name: 'In Progress' },
        { id: '21', name: 'In Review' },
        { id: '31', name: 'Done' },
      ],
    });
  });

  it('moves the Issue to In Progress when a Run starts and records it on the Feature', async () => {
    const { service, store, onFeatureChanged } = setup(makeFeature(), jira);
    await service.syncStep(PROJECT, 'issue-jira-10001', 'inProgress');

    expect(posts(jira)).toEqual([
      {
        method: 'POST',
        path: '/rest/api/3/issue/PBSDE-1/transitions',
        body: { transition: { id: '11' } },
      },
    ]);
    expect(store.get('issue-jira-10001')!.issueSync?.inProgress).toBeTruthy();
    expect(store.get('issue-jira-10001')!.issueSync?.error).toBeUndefined();
    expect(onFeatureChanged).toHaveBeenCalled();
  });

  it('reports each step only once', async () => {
    const { service } = setup(makeFeature(), jira);
    await service.syncStep(PROJECT, 'issue-jira-10001', 'inProgress');
    await service.syncStep(PROJECT, 'issue-jira-10001', 'inProgress');
    expect(posts(jira)).toHaveLength(1);
  });

  it('moves to In Review and comments the PR link', async () => {
    const { service } = setup(makeFeature(), jira);
    await service.syncStep(PROJECT, 'issue-jira-10001', 'inReview', {
      prUrl: 'https://github.com/acme/app/pull/7',
    });
    const [transition, comment] = posts(jira);
    expect(transition.path).toBe('/rest/api/3/issue/PBSDE-1/transitions');
    expect(transition.body).toEqual({ transition: { id: '21' } });
    expect(comment.path).toBe('/rest/api/3/issue/PBSDE-1/comment');
    expect(JSON.stringify(comment.body)).toContain('https://github.com/acme/app/pull/7');
  });

  it('uses the Project mapping for the board transition names', async () => {
    jira = fakeJira({ transitions: [{ id: '51', name: 'Start work' }] });
    const { service, store } = setup(makeFeature(), jira, {
      transitions: { inProgress: 'Start work' },
    });
    await service.syncStep(PROJECT, 'issue-jira-10001', 'inProgress');
    expect(posts(jira)[0].body).toEqual({ transition: { id: '51' } });
    expect(store.get('issue-jira-10001')!.issueSync?.inProgress).toBeTruthy();
  });

  it('matches the transition by the status it leads to', async () => {
    jira = fakeJira({ transitions: [{ id: '41', name: 'Send to QA', to: { name: 'In Review' } }] });
    const { service } = setup(makeFeature(), jira);
    await service.syncStep(PROJECT, 'issue-jira-10001', 'inReview');
    expect(posts(jira)[0].body).toEqual({ transition: { id: '41' } });
  });

  it('does not transition an Issue that is already in the wanted status', async () => {
    jira = fakeJira({ status: 'in progress', transitions: [] });
    const { service, store } = setup(makeFeature(), jira);
    await service.syncStep(PROJECT, 'issue-jira-10001', 'inProgress');
    expect(posts(jira)).toHaveLength(0);
    expect(store.get('issue-jira-10001')!.issueSync?.inProgress).toBeTruthy();
  });

  it('shows a clear error on the Feature when the transition is missing or renamed', async () => {
    jira = fakeJira({ transitions: [{ id: '11', name: 'Start' }] });
    const { service, store } = setup(makeFeature(), jira);
    await expect(service.syncStep(PROJECT, 'issue-jira-10001', 'inProgress')).resolves.toBe(
      undefined
    );

    const sync = store.get('issue-jira-10001')!.issueSync!;
    expect(sync.inProgress).toBeUndefined();
    expect(sync.error?.step).toBe('inProgress');
    expect(sync.error?.message).toContain('"In Progress"');
    expect(sync.error?.message).toContain('PBSDE-1');
    expect(sync.error?.message).toContain('"Start"');
    expect(sync.error?.message).toContain('Project Settings');
    expect(posts(jira)).toHaveLength(0);
  });

  it('records a Jira failure on the Feature without throwing, and never leaks the token', async () => {
    jira = fakeJira({ failStatus: 401 });
    const { service, store } = setup(makeFeature(), jira);
    await expect(service.syncStep(PROJECT, 'issue-jira-10001', 'done')).resolves.toBe(undefined);
    const error = store.get('issue-jira-10001')!.issueSync!.error!;
    expect(error.step).toBe('done');
    expect(error.message).toMatch(/rejected/);
    expect(error.message).not.toContain('secret-xyz-123');
  });

  it('records an error when Jira is not set up for the Project', async () => {
    const { service, store, features } = setup(makeFeature(), jira);
    (service as unknown as { settingsReader: unknown }).settingsReader = {
      getCredentials: async () => ({}),
      getProjectSettings: async () => ({}),
    };
    await service.syncStep(PROJECT, 'issue-jira-10001', 'inProgress');
    expect(store.get('issue-jira-10001')!.issueSync?.error?.message).toContain('not set up');
    expect(features.update).toHaveBeenCalled();
    expect(jira.calls).toHaveLength(0);
  });

  it('keeps In Review recorded but reports a failed comment', async () => {
    jira = fakeJira({ transitions: [{ id: '21', name: 'In Review' }], failComment: true });
    const { service, store } = setup(makeFeature(), jira);
    await service.syncStep(PROJECT, 'issue-jira-10001', 'inReview', {
      prUrl: 'https://github.com/acme/app/pull/7',
    });
    const sync = store.get('issue-jira-10001')!.issueSync!;
    expect(sync.inReview).toBeTruthy();
    expect(sync.error?.message).toContain('link could not be added');
  });

  it('clears an earlier error when a later sync succeeds', async () => {
    const { service, store } = setup(
      makeFeature({
        issueSync: { error: { step: 'inProgress', message: 'old', at: '2026-01-01T00:00:00Z' } },
      }),
      jira
    );
    await service.syncStep(PROJECT, 'issue-jira-10001', 'inReview');
    expect(store.get('issue-jira-10001')!.issueSync?.error).toBeUndefined();
  });

  it('ignores Features that are not linked to a Jira Issue', async () => {
    const plain = makeFeature({ issueSource: undefined, issueKey: undefined, issueId: undefined });
    const github = makeFeature({ id: 'gh', issueSource: 'github' });
    const { service, features } = setup([plain, github], jira);
    await service.syncStep(PROJECT, plain.id, 'inProgress');
    await service.syncStep(PROJECT, 'gh', 'inProgress');
    expect(jira.calls).toHaveLength(0);
    expect(features.update).not.toHaveBeenCalled();
  });

  it('serialises concurrent triggers so a step is reported once', async () => {
    const { service } = setup(makeFeature(), jira);
    await Promise.all([
      service.syncStep(PROJECT, 'issue-jira-10001', 'inProgress'),
      service.syncStep(PROJECT, 'issue-jira-10001', 'inProgress'),
    ]);
    expect(posts(jira)).toHaveLength(1);
  });

  describe('syncMergedPullRequests', () => {
    const merged = new Map([['feature/PBSDE-1-add-login', { state: 'MERGED' }]]);

    it('moves the Issue to Done once the PR is merged', async () => {
      const { service, store } = setup(
        makeFeature({ issueSync: { inReview: '2026-12-01T00:00:00Z' } }),
        jira
      );
      await service.syncMergedPullRequests(PROJECT, merged);
      expect(posts(jira)[0].body).toEqual({ transition: { id: '31' } });
      expect(store.get('issue-jira-10001')!.issueSync?.done).toBeTruthy();

      await service.syncMergedPullRequests(PROJECT, merged);
      expect(posts(jira)).toHaveLength(1);
    });

    it('never reaches Done while the PR is only open or closed unmerged', async () => {
      const { service } = setup(makeFeature({ issueSync: { inReview: 'x' } }), jira);
      await service.syncMergedPullRequests(
        PROJECT,
        new Map([
          ['feature/PBSDE-1-add-login', { state: 'OPEN' }],
          ['other', { state: 'CLOSED' }],
        ])
      );
      await service.syncMergedPullRequests(
        PROJECT,
        new Map([['feature/PBSDE-1-add-login', { state: 'CLOSED' }]])
      );
      expect(jira.calls).toHaveLength(0);
    });

    it('does not retry a failed Done on every refresh', async () => {
      jira = fakeJira({ transitions: [] });
      const { service, features } = setup(makeFeature(), jira);
      await service.syncMergedPullRequests(PROJECT, merged);
      const callsAfterFirst = jira.calls.length;
      expect(callsAfterFirst).toBeGreaterThan(0);
      await service.syncMergedPullRequests(PROJECT, merged);
      expect(jira.calls).toHaveLength(callsAfterFirst);
      expect(features.update).toHaveBeenCalledTimes(1);
    });

    it('survives the Feature store failing', async () => {
      const { service, features } = setup(makeFeature(), jira);
      vi.mocked(features.getAll).mockRejectedValueOnce(new Error('disk'));
      await expect(service.syncMergedPullRequests(PROJECT, merged)).resolves.toBe(undefined);
    });
  });
});

describe('buildCommentBody', () => {
  it('links bare URLs in an Atlassian document', () => {
    const body = buildCommentBody('Opened a PR:\nhttps://github.com/a/b/pull/1') as {
      content: Array<{ content?: Array<{ marks?: unknown[]; text: string }> }>;
    };
    expect(body.content).toHaveLength(2);
    const link = body.content[1].content![0];
    expect(link.text).toBe('https://github.com/a/b/pull/1');
    expect(link.marks).toEqual([
      { type: 'link', attrs: { href: 'https://github.com/a/b/pull/1' } },
    ]);
  });
});
