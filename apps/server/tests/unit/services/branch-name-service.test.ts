import { describe, it, expect, vi } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import type {
  BranchPatternDetection,
  BranchPatternSettings,
  ProjectSettings,
} from '@automaker/types';
import { BranchNameService, listExistingBranchNames } from '@/services/branch-name-service.js';
import type { SettingsService } from '@/services/settings-service.js';

function fakeSettingsService(initial: Partial<ProjectSettings> = {}) {
  let stored: ProjectSettings = { version: 1, ...initial };
  const service = {
    getProjectSettings: vi.fn(async () => stored),
    updateProjectSettings: vi.fn(async (_path: string, updates: Partial<ProjectSettings>) => {
      stored = { ...stored, ...updates };
      return stored;
    }),
  };
  return { service: service as unknown as SettingsService, raw: service, get: () => stored };
}

const detection = (settings: BranchPatternSettings): BranchPatternDetection => ({
  settings,
  source: 'enforcing-rule',
  detail: 'package.json',
});

describe('BranchNameService', () => {
  it('renders a Jira key from the saved Branch Pattern', async () => {
    const { service } = fakeSettingsService({
      branchPattern: { pattern: '{type}/{key}-{slug}', confirmed: true },
    });
    const names = new BranchNameService(service, {
      listExistingBranches: async () => new Set(),
      detect: vi.fn(),
    });
    expect(
      await names.generate('/p', { issueKey: 'PBCDE-1234', issueType: 'Bug', title: 'Fix login' })
    ).toEqual({ success: true, branchName: 'fix/PBCDE-1234-fix-login' });
  });

  it('adds a suffix only when the branch already exists', async () => {
    const { service } = fakeSettingsService({ branchPattern: { pattern: '{key}-{slug}' } });
    const names = new BranchNameService(service, {
      listExistingBranches: async () => new Set(['123-fix-login']),
    });
    expect(await names.generate('/p', { issueKey: '123', title: 'Fix login' })).toEqual({
      success: true,
      branchName: '123-fix-login-2',
    });
    expect(await names.generate('/p', { issueKey: '124', title: 'Fix login' })).toEqual({
      success: true,
      branchName: '124-fix-login',
    });
  });

  it('fails with "link a Jira Issue first" when the enforcing rule needs a key', async () => {
    const { service } = fakeSettingsService({
      branchPattern: {
        pattern: '{key}-{slug}',
        enforcingRule: { regex: '^[A-Z]+-[0-9]+-.+$', source: '.husky/pre-push' },
      },
    });
    const names = new BranchNameService(service, { listExistingBranches: async () => new Set() });
    const result = await names.generate('/p', { title: 'Fix login' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toMatch(/link a Jira Issue first/);
      expect(result.missingIssueKey).toBe(true);
    }
  });

  it('detects and stores an unconfirmed pattern the first time a Project needs one', async () => {
    const { service, get } = fakeSettingsService();
    const detect = vi.fn(async () =>
      detection({ pattern: '{key}-{slug}', confirmed: false, detectedFrom: 'enforcing-rule' })
    );
    const names = new BranchNameService(service, {
      detect,
      listExistingBranches: async () => new Set(),
    });
    expect(await names.generate('/p', { title: 'Fix login' })).toEqual({
      success: true,
      branchName: 'fix-login',
    });
    expect(get().branchPattern?.pattern).toBe('{key}-{slug}');
    expect(get().branchPattern?.confirmed).toBe(false);

    await names.generate('/p', { title: 'Other' });
    expect(detect).toHaveBeenCalledTimes(1);
  });
});

describe('listExistingBranchNames', () => {
  it('lists local and remote branches without the remote prefix', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'branch-name-service-'));
    try {
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString();
      git('init', '-q', '-b', 'main');
      git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x');
      git('branch', 'feat/ABC-1-x');
      git('update-ref', 'refs/remotes/origin/fix/2-y', 'HEAD');
      const names = await listExistingBranchNames(dir);
      expect(names.has('main')).toBe(true);
      expect(names.has('feat/ABC-1-x')).toBe(true);
      expect(names.has('fix/2-y')).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
