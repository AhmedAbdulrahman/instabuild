import { describe, it, expect } from 'vitest';
import { explainGhAuthError, getGhTokenVariables } from '@/lib/gh-auth-error.js';

describe('explainGhAuthError', () => {
  it('names GH_TOKEN when gh reports bad credentials and it is set', () => {
    const out = explainGhAuthError('HTTP 401: Bad credentials', { GH_TOKEN: 'ghp_abc' });
    expect(out).toContain('GH_TOKEN is set');
    expect(out).toContain('overrides `gh auth login`');
    expect(out).not.toContain('ghp_abc');
  });

  it('names both variables when both are set', () => {
    const out = explainGhAuthError('Bad credentials', { GH_TOKEN: 'a', GITHUB_TOKEN: 'b' });
    expect(out).toContain('GH_TOKEN and GITHUB_TOKEN are set');
  });

  it('leaves the message alone without a token variable or for other errors', () => {
    expect(explainGhAuthError('HTTP 401: Bad credentials', {})).toBe('HTTP 401: Bad credentials');
    expect(explainGhAuthError('HTTP 404', { GH_TOKEN: 'a' })).toBe('HTTP 404');
  });

  it('ignores empty variables', () => {
    expect(getGhTokenVariables({ GH_TOKEN: '  ' })).toEqual([]);
  });
});
