import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import {
  detectBranchPattern,
  detectEnforcingRule,
  extractRegexCandidates,
  inferFromBranchNames,
  inferFromInstructionText,
  inferPatternFromExample,
  inferSettingsFromRule,
  createRepoReader,
  type RepoReader,
} from '../src/branch-pattern-detect.js';
import { buildBranchName } from '../src/branch-pattern.js';

function fakeRepo(files: Record<string, string>, remoteBranches: string[] = []): RepoReader {
  return {
    async readFile(p) {
      return files[p] ?? null;
    },
    async listDir(dir) {
      const prefix = `${dir}/`;
      return Object.keys(files)
        .filter((f) => f.startsWith(prefix) && !f.slice(prefix.length).includes('/'))
        .map((f) => f.slice(prefix.length));
    },
    async listRemoteBranches() {
      return remoteBranches;
    },
  };
}

describe('inferPatternFromExample', () => {
  it('reads placeholder examples', () => {
    expect(inferPatternFromExample('feature/<ticket>-<description>')?.pattern).toBe(
      'feature/{key}-{slug}'
    );
    expect(inferPatternFromExample('{type}/{key}-{slug}')?.pattern).toBe('{type}/{key}-{slug}');
    expect(inferPatternFromExample('<JIRA-KEY>-<short description>')?.pattern).toBe('{key}-{slug}');
    expect(inferPatternFromExample('feat/PROJ-123-<description>')?.pattern).toBe(
      'feat/{key}-{slug}'
    );
  });

  it('reads concrete branch names', () => {
    expect(inferPatternFromExample('feat/PBCDE-1234-fix-login')).toEqual({
      pattern: '{type}/{key}-{slug}',
      typeWord: 'feat',
    });
    expect(inferPatternFromExample('PBSDE-1234-fix-login')?.pattern).toBe('{key}-{slug}');
    expect(inferPatternFromExample('fix/123-broken-link')?.pattern).toBe('{type}/{key}-{slug}');
    expect(inferPatternFromExample('feature/dark-mode')?.pattern).toBe('{type}/{slug}');
  });

  it('ignores things that are not branch examples', () => {
    expect(inferPatternFromExample('origin/main')).toBeNull();
    expect(inferPatternFromExample('git checkout -b')).toBeNull();
    expect(inferPatternFromExample('just-a-slug')).toBeNull();
    expect(inferPatternFromExample('<unknown-thing>/<slug>')).toBeNull();
  });
});

describe('enforcing rule: validate-branch-name config', () => {
  it('reads the pattern from package.json', async () => {
    const repo = fakeRepo({
      'package.json': JSON.stringify({
        'validate-branch-name': {
          pattern: '^(feat|fix)/[A-Z]+-[0-9]+-[a-z0-9-]+$',
          errorMsg: 'bad branch',
        },
      }),
    });
    const rule = await detectEnforcingRule(repo);
    expect(rule).toEqual({
      regex: '^(feat|fix)/[A-Z]+-[0-9]+-[a-z0-9-]+$',
      source: 'package.json (validate-branch-name)',
    });

    const detection = await detectBranchPattern(repo);
    expect(detection.source).toBe('enforcing-rule');
    expect(detection.settings.pattern).toBe('{type}/{key}-{slug}');
    expect(detection.settings.defaultType).toBe('feat');
    expect(detection.settings.typeMapping).toEqual({ bug: 'fix' });
    expect(detection.settings.enforcingRule?.regex).toBe(rule?.regex);
    expect(detection.settings.confirmed).toBe(false);
  });

  it('reads a .validate-branch-namerc file and maps feature/bugfix types', async () => {
    const repo = fakeRepo({
      '.validate-branch-namerc': JSON.stringify({
        pattern: '^(feature|bugfix)/[A-Z]+-\\d+-[a-z0-9-]+$',
      }),
    });
    const detection = await detectBranchPattern(repo);
    expect(detection.source).toBe('enforcing-rule');
    expect(detection.settings.pattern).toBe('{type}/{key}-{slug}');
    expect(detection.settings.defaultType).toBe('feature');
    expect(detection.settings.typeMapping).toEqual({ bug: 'bugfix' });
  });

  it('waives the key for names of Features with no Issue', async () => {
    const repo = fakeRepo({
      'package.json': JSON.stringify({
        'validate-branch-name': { pattern: '^[A-Z][A-Z0-9]+-[0-9]+-[a-z0-9-]+$' },
      }),
    });
    const { settings } = await detectBranchPattern(repo);
    expect(settings.pattern).toBe('{key}-{slug}');
    const noKey = buildBranchName({ title: 'Fix login' }, settings);
    // A Feature with no Issue has no key, so the rule's key requirement is waived
    expect(noKey).toEqual({ ok: true, branchName: 'fix-login' });
    expect(buildBranchName({ title: 'Fix login', issueKey: 'PBSDE-1234' }, settings)).toEqual({
      ok: true,
      branchName: 'PBSDE-1234-fix-login',
    });
  });
});

describe('enforcing rule: husky hook', () => {
  it('reads a bash regex from a husky hook', async () => {
    const repo = fakeRepo({
      '.husky/pre-push': [
        '#!/bin/sh',
        'branch="$(git rev-parse --abbrev-ref HEAD)"',
        'valid_branch_regex="^(feat|fix|chore)\\/[A-Z]+-[0-9]+-[a-z0-9._-]+$"',
        'if [[ ! $branch =~ $valid_branch_regex ]]; then',
        '  echo "Bad branch name"; exit 1',
        'fi',
      ].join('\n'),
    });
    const rule = await detectEnforcingRule(repo);
    expect(rule?.source).toBe('.husky/pre-push');
    expect(new RegExp(rule!.regex).test('feat/ABC-1-x')).toBe(true);
    const detection = await detectBranchPattern(repo);
    expect(detection.settings.pattern).toBe('{type}/{key}-{slug}');
  });

  it('follows a husky hook that runs validate-branch-name to its config', async () => {
    const repo = fakeRepo({
      '.husky/pre-commit': 'npx validate-branch-name',
      '.validate-branch-namerc.json': JSON.stringify({ pattern: '^[0-9]+-[a-z0-9-]+$' }),
    });
    const rule = await detectEnforcingRule(repo);
    expect(rule?.regex).toBe('^[0-9]+-[a-z0-9-]+$');
  });

  it('ignores hooks that have nothing to do with branch names', async () => {
    const repo = fakeRepo({ '.husky/pre-commit': 'npx lint-staged\necho "^v[0-9]+ tag check"' });
    expect(await detectEnforcingRule(repo)).toBeNull();
  });
});

describe('enforcing rule: lefthook', () => {
  it('reads a grep -E rule from lefthook.yml', async () => {
    const repo = fakeRepo({
      'lefthook.yml': [
        'pre-push:',
        '  commands:',
        '    branch-name:',
        "      run: git rev-parse --abbrev-ref HEAD | grep -Eq '^(feat|fix)/[0-9]+-[a-z0-9-]+$'",
      ].join('\n'),
    });
    const rule = await detectEnforcingRule(repo);
    expect(rule).toEqual({ regex: '^(feat|fix)/[0-9]+-[a-z0-9-]+$', source: 'lefthook.yml' });
    const detection = await detectBranchPattern(repo);
    expect(detection.settings.pattern).toBe('{type}/{key}-{slug}');
    const noKey = buildBranchName({ title: 'x' }, detection.settings);
    // A Feature with no Issue has no key, so the rule's key requirement is waived
    expect(noKey).toEqual({ ok: true, branchName: 'feat/x' });
  });
});

describe('enforcing rule: CI branch-name check', () => {
  it('reads the regex input of a branch-name action', async () => {
    const repo = fakeRepo({
      '.github/workflows/branch.yml': [
        'name: Branch name',
        'on: pull_request',
        'jobs:',
        '  check:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - uses: deepakputhraya/action-branch-name@master',
        '        with:',
        "          regex: '^[A-Z]+-[0-9]+-[a-z0-9-]+$'",
      ].join('\n'),
    });
    const rule = await detectEnforcingRule(repo);
    expect(rule).toEqual({
      regex: '^[A-Z]+-[0-9]+-[a-z0-9-]+$',
      source: '.github/workflows/branch.yml',
    });
    expect((await detectBranchPattern(repo)).settings.pattern).toBe('{key}-{slug}');
  });

  it('reads a shell check on GITHUB_HEAD_REF', async () => {
    const repo = fakeRepo({
      '.github/workflows/ci.yaml': [
        'steps:',
        '  - run: |',
        '      [[ "$GITHUB_HEAD_REF" =~ ^(feature|hotfix)/.+$ ]] || exit 1',
      ].join('\n'),
    });
    const rule = await detectEnforcingRule(repo);
    expect(rule?.regex).toBe('^(feature|hotfix)/.+$');
    const detection = await detectBranchPattern(repo);
    expect(detection.settings.pattern).toBe('{type}/{key}-{slug}');
    expect(detection.settings.defaultType).toBe('feature');
    expect(detection.settings.typeMapping).toEqual({ bug: 'hotfix' });
  });
});

describe('instruction text', () => {
  it('reads a placeholder example from CONTRIBUTING.md', async () => {
    const repo = fakeRepo({
      'CONTRIBUTING.md': '# Contributing\n\nName branches `feat/<jira-key>-<description>`.\n',
    });
    const detection = await detectBranchPattern(repo);
    expect(detection.source).toBe('instructions');
    expect(detection.detail).toBe('CONTRIBUTING.md');
    expect(detection.settings.pattern).toBe('feat/{key}-{slug}');
  });

  it('reads a concrete example under a branch heading in AGENTS.md', async () => {
    const repo = fakeRepo({
      'AGENTS.md': '## Branches\n\nFor example `fix/PBSDE-1234-login-timeout`.\n',
    });
    const detection = await detectBranchPattern(repo);
    expect(detection.source).toBe('instructions');
    expect(detection.settings.pattern).toBe('{type}/{key}-{slug}');
    expect(detection.settings.typeMapping).toEqual({ bug: 'fix' });
  });

  it('reads CLAUDE.md and Copilot instructions', () => {
    expect(
      inferFromInstructionText('Branch name: `feat/22-branch-pattern`')?.settings.pattern
    ).toBe('{type}/{key}-{slug}');
    expect(
      inferFromInstructionText('Always create branches as {key}-{slug}, e.g. ABC-1-thing.')
        ?.settings.pattern
    ).toBe('{key}-{slug}');
  });

  it('reads .github/copilot-instructions.md', async () => {
    const repo = fakeRepo({
      '.github/copilot-instructions.md': 'Use branch names like `PBSDE-1234-fix-login`.',
    });
    const detection = await detectBranchPattern(repo);
    expect(detection.detail).toBe('.github/copilot-instructions.md');
    expect(detection.settings.pattern).toBe('{key}-{slug}');
  });

  it('ignores text that does not talk about branches', () => {
    expect(inferFromInstructionText('Run `feat/<description>` somewhere.')).toBeNull();
  });

  it('enforcing rules win over instruction text', async () => {
    const repo = fakeRepo({
      'CONTRIBUTING.md': 'Branch: `feature/<description>`',
      'package.json': JSON.stringify({ 'validate-branch-name': { pattern: '^[0-9]+-.+$' } }),
    });
    const detection = await detectBranchPattern(repo);
    expect(detection.source).toBe('enforcing-rule');
    expect(detection.settings.pattern).toBe('{key}-{slug}');
  });
});

describe('recent remote branch names', () => {
  it('picks the most common shape', () => {
    const result = inferFromBranchNames([
      'main',
      'feature/PBSDE-1-a',
      'bugfix/PBSDE-2-b',
      'feature/PBSDE-3-c',
      'dependabot/npm_and_yarn/x-1.0',
      'random',
    ]);
    expect(result?.settings.pattern).toBe('{type}/{key}-{slug}');
    expect(result?.settings.defaultType).toBe('feature');
    expect(result?.settings.typeMapping).toEqual({ bug: 'bugfix' });
  });

  it('returns null when there is no clear convention', () => {
    expect(inferFromBranchNames(['main', 'foo', 'bar', 'feat/x'])).toBeNull();
  });

  it('is used when no rule or instruction exists', async () => {
    const repo = fakeRepo({}, ['PBSDE-1-a', 'PBSDE-2-b', 'PBSDE-3-c', 'main']);
    const detection = await detectBranchPattern(repo);
    expect(detection.source).toBe('remote-branches');
    expect(detection.settings.pattern).toBe('{key}-{slug}');
    expect(detection.evidence).toContain('PBSDE-1-a');
  });

  it('falls back to the default pattern', async () => {
    const detection = await detectBranchPattern(fakeRepo({}, ['main']));
    expect(detection.source).toBe('default');
    expect(detection.settings.pattern).toBe('feature/{key}-{slug}');
  });
});

describe('inferSettingsFromRule', () => {
  it('returns null for a rule nothing can satisfy', () => {
    expect(inferSettingsFromRule({ regex: '^release/v[0-9]+$', source: 'x' })).toBeNull();
  });
});

describe('extractRegexCandidates', () => {
  it('converts POSIX classes', () => {
    expect(extractRegexCandidates("re='^[[:digit:]]+-[[:lower:]-]+$'")).toEqual([
      '^[0-9]+-[a-z-]+$',
    ]);
  });
});

describe('createRepoReader', () => {
  it('reads files and directories from disk', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'branch-pattern-'));
    try {
      await mkdir(path.join(dir, '.husky'));
      await writeFile(path.join(dir, '.husky', 'pre-push'), 'x');
      const reader = createRepoReader(dir);
      expect(await reader.readFile('.husky/pre-push')).toBe('x');
      expect(await reader.readFile('missing')).toBeNull();
      expect(await reader.listDir('.husky')).toEqual(['pre-push']);
      expect(await reader.listDir('nope')).toEqual([]);
      expect(await reader.listRemoteBranches()).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
