import { describe, it, expect } from 'vitest';
import {
  slugifyBranchTitle,
  resolveBranchType,
  renderBranchPattern,
  buildBranchName,
  checkBranchNameRule,
  pickAvailableBranchName,
} from '../src/branch-pattern.js';

describe('slugifyBranchTitle', () => {
  it('produces lowercase kebab-case', () => {
    expect(slugifyBranchTitle('Fix Login: OAuth Redirect!')).toBe('fix-login-oauth-redirect');
  });

  it('strips accents and collapses separators', () => {
    expect(slugifyBranchTitle('  Café   déjà -- vu  ')).toBe('cafe-deja-vu');
  });

  it('caps the slug at about 50 characters without a trailing hyphen', () => {
    const slug = slugifyBranchTitle(
      'Add a very long feature title that keeps going and going well past the limit'
    );
    expect(slug.length).toBeLessThanOrEqual(50);
    expect(slug.endsWith('-')).toBe(false);
    expect(slug.startsWith('add-a-very-long-feature-title')).toBe(true);
  });

  it('falls back to "untitled" when nothing is left', () => {
    expect(slugifyBranchTitle('!!!')).toBe('untitled');
  });
});

describe('resolveBranchType', () => {
  it('maps Bug to fix by default (case-insensitive)', () => {
    expect(resolveBranchType('Bug')).toBe('fix');
    expect(resolveBranchType('bug')).toBe('fix');
  });

  it('uses feat for other Issue types and for no Issue', () => {
    expect(resolveBranchType('Story')).toBe('feat');
    expect(resolveBranchType(undefined)).toBe('feat');
  });

  it('honours a per-Project mapping and default type', () => {
    const settings = {
      pattern: '{type}/{slug}',
      typeMapping: { Bug: 'bugfix', Chore: 'chore' },
      defaultType: 'feature',
    };
    expect(resolveBranchType('bug', settings)).toBe('bugfix');
    expect(resolveBranchType('Chore', settings)).toBe('chore');
    expect(resolveBranchType('Story', settings)).toBe('feature');
    expect(resolveBranchType(undefined, settings)).toBe('feature');
  });
});

describe('renderBranchPattern', () => {
  it('renders a Jira key exactly as the tracker writes it', () => {
    expect(
      renderBranchPattern('{key}-{slug}', {
        issueKey: 'PBSDE-1234',
        issueType: 'Bug',
        title: 'Fix login',
      })
    ).toBe('PBSDE-1234-fix-login');
    expect(
      renderBranchPattern('{type}/{key}-{slug}', {
        issueKey: 'PBCDE-1234',
        issueType: 'Bug',
        title: 'Fix login',
      })
    ).toBe('fix/PBCDE-1234-fix-login');
  });

  it('renders a GitHub issue number', () => {
    expect(
      renderBranchPattern('{type}/{key}-{slug}', {
        issueKey: '123',
        issueType: 'Feature',
        title: 'Add dark mode',
      })
    ).toBe('feat/123-add-dark-mode');
    expect(renderBranchPattern('{key}-{slug}', { issueKey: '#42', title: 'Docs' })).toBe('42-docs');
  });

  it('leaves the key out with no leftover separators when there is no Issue', () => {
    expect(renderBranchPattern('{key}-{slug}', { title: 'Fix login' })).toBe('fix-login');
    expect(renderBranchPattern('feat/{key}-{slug}', { title: 'Fix login' })).toBe('feat/fix-login');
    expect(renderBranchPattern('{type}/{key}/{slug}', { title: 'Fix login' })).toBe(
      'feat/fix-login'
    );
    expect(renderBranchPattern('{type}/{slug}-{key}', { title: 'Fix login' })).toBe(
      'feat/fix-login'
    );
    expect(renderBranchPattern('{type}-{key}_{slug}', { title: 'Fix login' })).toBe(
      'feat-fix-login'
    );
  });

  it('keeps the default pattern equivalent to the old feature/<slug> names', () => {
    expect(renderBranchPattern('feature/{key}-{slug}', { title: 'Fix Login' })).toBe(
      'feature/fix-login'
    );
  });
});

describe('checkBranchNameRule', () => {
  const rule = { regex: '^(feat|fix)/[A-Z]+-[0-9]+-[a-z0-9-]+$', source: '.husky/pre-push' };

  it('passes names that match the rule', () => {
    expect(checkBranchNameRule('fix/ABC-1-login', rule)).toBe(true);
  });

  it('fails names that do not match the rule', () => {
    expect(checkBranchNameRule('fix/login', rule)).toBe(false);
  });

  it('passes anything when there is no rule', () => {
    expect(checkBranchNameRule('whatever', null)).toBe(true);
  });

  it('treats an invalid regex as no rule rather than blocking everything', () => {
    expect(checkBranchNameRule('x', { regex: '([', source: 'x' })).toBe(true);
  });
});

describe('buildBranchName', () => {
  const enforcing = {
    pattern: '{type}/{key}-{slug}',
    enforcingRule: {
      regex: '^(feat|fix)/[A-Z][A-Z0-9]+-[0-9]+-[a-z0-9-]+$',
      source: 'package.json (validate-branch-name)',
    },
  };

  it('builds a name that passes the enforcing rule when a Jira key is linked', () => {
    const result = buildBranchName(
      { issueKey: 'PBSDE-1234', issueType: 'Bug', title: 'Fix login' },
      enforcing
    );
    expect(result).toEqual({ ok: true, branchName: 'fix/PBSDE-1234-fix-login' });
  });

  it('fails with "link a Jira Issue first" when the rule requires a key and none is linked', () => {
    const result = buildBranchName({ title: 'Fix login' }, enforcing);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/link a Jira Issue first/i);
      expect(result.missingIssueKey).toBe(true);
    }
  });

  it('never makes up a key', () => {
    const result = buildBranchName({ title: 'Fix login' }, enforcing);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.branchName).toBe('feat/fix-login');
  });

  it('asks for an Issue (not specifically Jira) when the rule wants a numeric key', () => {
    const result = buildBranchName(
      { title: 'Fix login' },
      { pattern: '{key}-{slug}', enforcingRule: { regex: '^[0-9]+-.+$', source: 'ci' } }
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/link an Issue first/i);
  });

  it('reports a rule mismatch that a key would not fix', () => {
    const result = buildBranchName(
      { issueKey: 'ABC-1', title: 'Fix login' },
      { pattern: '{key}-{slug}', enforcingRule: { regex: '^release/.+$', source: 'ci' } }
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.missingIssueKey).toBe(false);
      expect(result.error).toContain('ci');
    }
  });

  it('uses the default pattern when the Project has no setting', () => {
    expect(buildBranchName({ title: 'Fix login' })).toEqual({
      ok: true,
      branchName: 'feature/fix-login',
    });
    expect(buildBranchName({ title: 'Fix login', issueKey: '7' })).toEqual({
      ok: true,
      branchName: 'feature/7-fix-login',
    });
  });
});

describe('pickAvailableBranchName', () => {
  it('returns the name unchanged when it is free', async () => {
    expect(await pickAvailableBranchName('feat/x', async () => false)).toBe('feat/x');
  });

  it('adds a suffix only when the name already exists', async () => {
    const taken = new Set(['feat/x', 'feat/x-2']);
    expect(await pickAvailableBranchName('feat/x', async (n) => taken.has(n))).toBe('feat/x-3');
  });

  it('skips suffixed names that would break the enforcing rule', async () => {
    const rule = { regex: '^feat/x(-[0-9]+)?$', source: 'ci' };
    const taken = new Set(['feat/x']);
    expect(await pickAvailableBranchName('feat/x', async (n) => taken.has(n), rule)).toBe(
      'feat/x-2'
    );
  });
});
