import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Feature, Issue, IssueSource } from '@instabuild/types';
import {
  IssueImportService,
  type IssueImportFeatureStore,
} from '@/services/issue-sources/issue-import-service.js';

/** In-memory stand-in for FeatureLoader */
class MemoryFeatureStore implements IssueImportFeatureStore {
  features = new Map<string, Feature>();
  getAll = vi.fn(async (_projectPath: string) => [...this.features.values()]);
  create = vi.fn(async (_projectPath: string, data: Partial<Feature>) => {
    const feature = { category: '', description: '', ...data } as Feature;
    if (this.features.has(feature.id)) throw new Error(`duplicate ${feature.id}`);
    this.features.set(feature.id, feature);
    return feature;
  });
  update = vi.fn(async (_projectPath: string, id: string, updates: Partial<Feature>) => {
    const feature = { ...this.features.get(id)!, ...updates } as Feature;
    this.features.set(id, feature);
    return feature;
  });
}

function jiraIssue(id: string, overrides: Partial<Issue> = {}): Issue {
  return {
    source: 'jira',
    id,
    key: `PBSDE-${id}`,
    url: `https://acme.atlassian.net/browse/PBSDE-${id}`,
    title: `Story ${id}`,
    type: 'Story',
    state: 'open',
    status: 'To Do',
    description: `Description ${id}`,
    acceptanceCriteria: `- criterion ${id}`,
    labels: [],
    priority: 'High',
    updatedAt: '2026-12-01T00:00:00.000+0000',
    raw: {},
    ...overrides,
  };
}

function fakeSource(issues: () => Issue[], configured = true): IssueSource {
  return {
    id: 'jira',
    displayName: 'Jira',
    isConfigured: vi.fn(async () => configured),
    checkConnection: vi.fn(async () => ({ ok: true })),
    listIssues: vi.fn(async () => issues()),
  };
}

/** The board as a person sees it: what's on each Feature, minus timestamps */
function board(store: MemoryFeatureStore) {
  return [...store.features.values()]
    .map(({ createdAt: _c, updatedAt: _u, ...rest }) => rest)
    .sort((a, b) => a.id.localeCompare(b.id));
}

describe('IssueImportService', () => {
  const projectPath = '/projects/app';
  let store: MemoryFeatureStore;
  let issues: Issue[];
  let source: IssueSource;
  let service: IssueImportService;

  beforeEach(() => {
    store = new MemoryFeatureStore();
    issues = [jiraIssue('1'), jiraIssue('2')];
    source = fakeSource(() => issues);
    service = new IssueImportService(store, [source]);
  });

  it('creates a Backlog Feature linked to each Issue', async () => {
    const result = await service.importIssues(projectPath, 'jira');

    expect(result).toMatchObject({ source: 'jira', skipped: false, total: 2, updated: [] });
    expect(result.created).toEqual(['issue-jira-1', 'issue-jira-2']);
    expect(store.features.get('issue-jira-1')).toMatchObject({
      id: 'issue-jira-1',
      title: 'Story 1',
      description: 'Description 1',
      acceptanceCriteria: '- criterion 1',
      status: 'backlog',
      category: 'From Jira',
      priority: 1,
      dependencies: [],
      issueSource: 'jira',
      issueId: '1',
      issueKey: 'PBSDE-1',
      issueUrl: 'https://acme.atlassian.net/browse/PBSDE-1',
      issueType: 'Story',
      issueUpdatedAt: '2026-12-01T00:00:00.000+0000',
    });
  });

  it('gives the same board when importing twice', async () => {
    await service.importIssues(projectPath, 'jira');
    const first = board(store);

    const again = await service.importIssues(projectPath, 'jira');

    expect(again.created).toEqual([]);
    expect(again.updated).toEqual([]);
    expect(again.unchanged).toEqual(['issue-jira-1', 'issue-jira-2']);
    expect(board(store)).toEqual(first);
    expect(store.create).toHaveBeenCalledTimes(2);
    expect(store.update).not.toHaveBeenCalled();
  });

  it('never duplicates an Issue when imports overlap (project open + Refresh)', async () => {
    const [a, b] = await Promise.all([
      service.importIssues(projectPath, 'jira'),
      service.importIssues(projectPath, 'jira'),
    ]);
    expect(a).toEqual(b);
    expect(store.features.size).toBe(2);
    expect(source.listIssues).toHaveBeenCalledTimes(1);
  });

  it('recognises a linked Feature whatever its ID', async () => {
    store.features.set('custom-id', {
      id: 'custom-id',
      category: 'Mine',
      description: 'Description 1',
      title: 'Story 1',
      issueSource: 'jira',
      issueId: '1',
      issueKey: 'PBSDE-1',
      issueUrl: issues[0].url,
      issueType: 'Story',
      issueUpdatedAt: issues[0].updatedAt,
      acceptanceCriteria: '- criterion 1',
    });
    const result = await service.importIssues(projectPath, 'jira');
    expect(result.unchanged).toEqual(['custom-id']);
    expect(result.created).toEqual(['issue-jira-2']);
  });

  it('refreshes content from the tracker when the Issue changed there, keeping local state', async () => {
    await service.importIssues(projectPath, 'jira');
    await store.update(projectPath, 'issue-jira-1', { status: 'in_progress', model: 'opus' });

    issues = [
      jiraIssue('1', {
        title: 'Story 1 (renamed)',
        acceptanceCriteria: '- new criterion',
        key: 'NEWKEY-1',
        url: 'https://acme.atlassian.net/browse/NEWKEY-1',
        updatedAt: '2026-12-05T00:00:00.000+0000',
      }),
      jiraIssue('2'),
    ];
    const result = await service.importIssues(projectPath, 'jira');

    expect(result.updated).toEqual(['issue-jira-1']);
    expect(result.unchanged).toEqual(['issue-jira-2']);
    expect(store.features.get('issue-jira-1')).toMatchObject({
      title: 'Story 1 (renamed)',
      acceptanceCriteria: '- new criterion',
      issueKey: 'NEWKEY-1',
      issueUrl: 'https://acme.atlassian.net/browse/NEWKEY-1',
      issueUpdatedAt: '2026-12-05T00:00:00.000+0000',
      status: 'in_progress',
      model: 'opus',
    });
  });

  it('keeps local edits while the Issue has not changed in the tracker', async () => {
    await service.importIssues(projectPath, 'jira');
    await store.update(projectPath, 'issue-jira-1', { description: 'edited in Instabuild' });
    store.update.mockClear();

    const result = await service.importIssues(projectPath, 'jira');

    expect(result.unchanged).toContain('issue-jira-1');
    expect(store.update).not.toHaveBeenCalled();
    expect(store.features.get('issue-jira-1')!.description).toBe('edited in Instabuild');
  });

  describe('Issues that left the sprint', () => {
    it('flags the Feature without moving, changing or removing it', async () => {
      await service.importIssues(projectPath, 'jira');
      await store.update(projectPath, 'issue-jira-1', { status: 'in_progress' });
      issues = [jiraIssue('2')];

      const result = await service.importIssues(projectPath, 'jira');

      expect(result.total).toBe(1);
      expect(result.leftSprint).toEqual(['issue-jira-1']);
      expect(result.unchanged).toEqual(['issue-jira-2']);
      const feature = store.features.get('issue-jira-1')!;
      expect(feature).toMatchObject({
        status: 'in_progress',
        title: 'Story 1',
        issueLeftSprint: true,
      });
      expect(Date.parse(feature.issueLeftSprintAt as string)).not.toBeNaN();
      expect(store.features.get('issue-jira-2')!.issueLeftSprint).toBeUndefined();
    });

    it('keeps the first timestamp and writes nothing when synced again', async () => {
      await service.importIssues(projectPath, 'jira');
      issues = [jiraIssue('2')];
      await service.importIssues(projectPath, 'jira');
      const flaggedAt = store.features.get('issue-jira-1')!.issueLeftSprintAt;
      store.update.mockClear();

      const again = await service.importIssues(projectPath, 'jira');

      expect(again.leftSprint).toEqual([]);
      expect(store.update).not.toHaveBeenCalled();
      expect(store.features.get('issue-jira-1')!.issueLeftSprintAt).toBe(flaggedAt);
    });

    it('clears the flag when the Issue is back in the sprint', async () => {
      await service.importIssues(projectPath, 'jira');
      issues = [jiraIssue('2')];
      await service.importIssues(projectPath, 'jira');
      issues = [jiraIssue('1'), jiraIssue('2')];

      const result = await service.importIssues(projectPath, 'jira');

      expect(result.returnedToSprint).toEqual(['issue-jira-1']);
      expect(result.leftSprint).toEqual([]);
      const feature = store.features.get('issue-jira-1')!;
      expect(feature.issueLeftSprint).toBeUndefined();
      expect(feature.issueLeftSprintAt).toBeUndefined();
    });

    it('flags every linked Feature when the sprint is empty', async () => {
      await service.importIssues(projectPath, 'jira');
      issues = [];
      const result = await service.importIssues(projectPath, 'jira');
      expect(result.leftSprint).toEqual(['issue-jira-1', 'issue-jira-2']);
    });

    it('never flags Features that are not linked to Jira', async () => {
      store.features.set('manual', { id: 'manual', category: 'Mine', description: 'By hand' });
      store.features.set('gh', {
        id: 'gh',
        category: 'Mine',
        description: 'From GitHub',
        issueSource: 'github',
        issueId: '7',
        issueKey: '7',
      });
      issues = [];

      const result = await service.importIssues(projectPath, 'jira');

      expect(result.leftSprint).toEqual([]);
      expect(store.features.get('manual')!.issueLeftSprint).toBeUndefined();
      expect(store.features.get('gh')!.issueLeftSprint).toBeUndefined();
    });

    it('never flags a Done Feature and clears a flag it already has', async () => {
      await service.importIssues(projectPath, 'jira');
      await store.update(projectPath, 'issue-jira-1', { status: 'done' });
      await store.update(projectPath, 'issue-jira-2', {
        status: 'completed',
        issueLeftSprint: true,
        issueLeftSprintAt: '2026-12-01T00:00:00.000Z',
      });
      issues = [];

      const result = await service.importIssues(projectPath, 'jira');

      expect(result.leftSprint).toEqual([]);
      expect(store.features.get('issue-jira-1')!.issueLeftSprint).toBeUndefined();
      const cleared = store.features.get('issue-jira-2')!;
      expect(cleared.issueLeftSprint).toBeUndefined();
      expect(cleared.issueLeftSprintAt).toBeUndefined();
    });

    it('flags nothing when the source is not set up', async () => {
      await service.importIssues(projectPath, 'jira');
      service = new IssueImportService(store, [fakeSource(() => [], false)]);
      const result = await service.importIssues(projectPath, 'jira');
      expect(result.skipped).toBe(true);
      expect(store.features.get('issue-jira-1')!.issueLeftSprint).toBeUndefined();
    });
  });

  it('skips a source that is not set up for the Project', async () => {
    service = new IssueImportService(store, [fakeSource(() => issues, false)]);
    const result = await service.importIssues(projectPath, 'jira');
    expect(result).toEqual({
      source: 'jira',
      skipped: true,
      total: 0,
      created: [],
      updated: [],
      unchanged: [],
      leftSprint: [],
      returnedToSprint: [],
    });
    expect(store.features.size).toBe(0);
  });

  it('rejects an unknown source', async () => {
    await expect(service.importIssues(projectPath, 'github')).rejects.toThrow(/github/);
  });

  it('uses the title when an Issue has no description', async () => {
    issues = [jiraIssue('3', { description: '', acceptanceCriteria: undefined, priority: 'Low' })];
    await service.importIssues(projectPath, 'jira');
    const feature = store.features.get('issue-jira-3')!;
    expect(feature.description).toBe('Story 3');
    expect(feature.acceptanceCriteria).toBeUndefined();
    expect(feature.priority).toBe(3);
  });

  describe('branches', () => {
    const namer = vi.fn(async (_p: string, input: { issueKey?: string; title: string }) => ({
      success: true as const,
      branchName: `feat/${input.issueKey}-x`,
    }));

    beforeEach(() => {
      namer.mockClear();
      service = new IssueImportService(store, [source], namer);
    });

    it('names a branch with its Issue key for every imported Feature', async () => {
      await service.importIssues(projectPath, 'jira');
      expect(store.features.get('issue-jira-1')?.branchName).toBe('feat/PBSDE-1-x');
      expect(store.features.get('issue-jira-2')?.branchName).toBe('feat/PBSDE-2-x');
      expect(namer).toHaveBeenCalledWith(projectPath, {
        issueKey: 'PBSDE-1',
        issueType: 'Story',
        title: 'Story 1',
      });
    });

    it('names a branch for an already imported Feature that has none', async () => {
      await new IssueImportService(store, [source]).importIssues(projectPath, 'jira');
      expect(store.features.get('issue-jira-1')?.branchName).toBeUndefined();
      await service.importIssues(projectPath, 'jira');
      expect(store.features.get('issue-jira-1')?.branchName).toBe('feat/PBSDE-1-x');
    });

    it('never overwrites a branch a Feature already has', async () => {
      await service.importIssues(projectPath, 'jira');
      store.features.set('issue-jira-1', {
        ...store.features.get('issue-jira-1')!,
        branchName: 'my/own-branch',
      });
      namer.mockClear();
      await service.importIssues(projectPath, 'jira');
      expect(store.features.get('issue-jira-1')?.branchName).toBe('my/own-branch');
      expect(namer).not.toHaveBeenCalledWith(
        projectPath,
        expect.objectContaining({ issueKey: 'PBSDE-1' })
      );
    });

    it('still imports a Feature when its branch cannot be named', async () => {
      namer.mockResolvedValueOnce({ success: false, error: 'bad' } as never);
      const result = await service.importIssues(projectPath, 'jira');
      expect(result.created).toHaveLength(2);
      expect(store.features.get('issue-jira-1')?.branchName).toBeUndefined();
    });
  });
});
