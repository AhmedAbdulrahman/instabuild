import { describe, it, expect } from 'vitest';
import type { Feature } from '@instabuild/types';
import {
  resolveIssueReference,
  formatIssueReferences,
  ensureIssueReferences,
  extractTestingNotes,
  extractAcceptanceCriteria,
  stripTemplateComments,
} from '@/lib/pr-description-context.js';

function feature(overrides: Partial<Feature> = {}): Feature {
  return { id: 'feature-1', category: 'Core', description: 'Do the thing', ...overrides };
}

describe('pr-description-context.ts', () => {
  describe('resolveIssueReference', () => {
    it('returns an empty reference for a Feature with no Issue', () => {
      expect(resolveIssueReference(feature())).toEqual({});
      expect(resolveIssueReference(null)).toEqual({});
    });

    it('reads the GitHub Issue number from a Feature created from an Issue', () => {
      expect(resolveIssueReference(feature({ id: 'issue-42-0b1c-uuid' }))).toEqual({
        githubIssueNumber: 42,
      });
    });

    it('reads the GitHub Issue number from the imported description', () => {
      const description = '**From GitHub Issue #7**\n\nThe body';
      expect(resolveIssueReference(feature({ description }))).toEqual({ githubIssueNumber: 7 });
    });

    it('prefers explicit issueNumber and issueKey fields', () => {
      expect(
        resolveIssueReference(feature({ id: 'issue-1-x', issueNumber: 9, issueKey: 'PROJ-123' }))
      ).toEqual({ githubIssueNumber: 9, issueKey: 'PROJ-123' });
    });

    it('ignores an issueKey that is not a tracker key', () => {
      expect(resolveIssueReference(feature({ issueKey: 'not a key' }))).toEqual({});
    });
  });

  describe('formatIssueReferences', () => {
    it('renders Closes #N for a GitHub Issue and the bare key for Jira', () => {
      expect(formatIssueReferences({ githubIssueNumber: 42, issueKey: 'PROJ-123' })).toEqual([
        'Closes #42',
        'PROJ-123',
      ]);
      expect(formatIssueReferences({})).toEqual([]);
    });
  });

  describe('ensureIssueReferences', () => {
    it('appends missing references', () => {
      expect(ensureIssueReferences('## Summary\nStuff', { githubIssueNumber: 42 })).toBe(
        '## Summary\nStuff\n\nCloses #42'
      );
    });

    it('does not duplicate references already present', () => {
      const body = 'Fixes things.\n\ncloses #42\n\nPROJ-123';
      expect(ensureIssueReferences(body, { githubIssueNumber: 42, issueKey: 'PROJ-123' })).toBe(
        body
      );
    });

    it('does not treat #420 as a reference to #42', () => {
      expect(ensureIssueReferences('Closes #420', { githubIssueNumber: 42 })).toBe(
        'Closes #420\n\nCloses #42'
      );
    });

    it('leaves the body alone with no Issue', () => {
      expect(ensureIssueReferences('Body', {})).toBe('Body');
    });
  });

  describe('extractTestingNotes', () => {
    it('returns the Verification Status section of the last summary and the result', () => {
      const output = [
        'Working...',
        '<verification>passed</verification>',
        '<summary>',
        '## Summary: Add login',
        '### Changes Implemented',
        '- Added form',
        '### Verification Status',
        '- Ran a Playwright test that logs in and sees the dashboard',
        '- Deleted the test afterwards',
        '</summary>',
      ].join('\n');

      expect(extractTestingNotes(output)).toEqual({
        result: 'passed',
        notes:
          '- Ran a Playwright test that logs in and sees the dashboard\n- Deleted the test afterwards',
      });
    });

    it('stops at the next heading', () => {
      const output = '### Verification Status\nRan npm test\n### Notes for Developer\nNone';
      expect(extractTestingNotes(output).notes).toBe('Ran npm test');
    });

    it('returns null notes and missing result when nothing was reported', () => {
      expect(extractTestingNotes('')).toEqual({ result: 'missing', notes: null });
      expect(extractTestingNotes(null)).toEqual({ result: 'missing', notes: null });
    });

    it('uses the last Verification Status section when the agent retried', () => {
      const output =
        '### Verification Status\nFirst try failed\n<verification>failed</verification>\n### Verification Status\nSecond try passed\n<verification>passed</verification>';
      expect(extractTestingNotes(output)).toEqual({ result: 'passed', notes: 'Second try passed' });
    });
  });

  describe('extractAcceptanceCriteria', () => {
    it('returns null when the Feature has none', () => {
      expect(extractAcceptanceCriteria(feature())).toBeNull();
      expect(extractAcceptanceCriteria(null)).toBeNull();
    });

    it('reads the "Acceptance Criteria:" block the enhancer appends', () => {
      const description = [
        'Add password reset',
        '',
        'Acceptance Criteria:',
        '',
        '1. Given a user, when they reset, then they get an email.',
        '',
        '2. Given an old link, when clicked, then it has expired.',
      ].join('\n');
      expect(extractAcceptanceCriteria(feature({ description }))).toBe(
        '1. Given a user, when they reset, then they get an email.\n\n2. Given an old link, when clicked, then it has expired.'
      );
    });

    it('reads a markdown Acceptance Criteria heading and stops at the next heading', () => {
      const description =
        '## Goal\nX\n\n## Acceptance Criteria\n- [ ] It works\n- [ ] It is fast\n\n## Notes\nnone';
      expect(extractAcceptanceCriteria(feature({ description }))).toBe(
        '- [ ] It works\n- [ ] It is fast'
      );
    });

    it('reads a bold Acceptance Criteria label and stops at a rule', () => {
      const description =
        '**Acceptance Criteria**\n- It works\n\n---\n\n**AI Validation Analysis:**';
      expect(extractAcceptanceCriteria(feature({ description }))).toBe('- It works');
    });

    it('accepts an explicit acceptanceCriteria field', () => {
      expect(extractAcceptanceCriteria(feature({ acceptanceCriteria: ['A', 'B'] }))).toBe(
        '- A\n- B'
      );
      expect(extractAcceptanceCriteria(feature({ acceptanceCriteria: 'Just this' }))).toBe(
        'Just this'
      );
    });
  });

  describe('stripTemplateComments', () => {
    it('removes HTML comments, including multi-line ones, and collapses blank lines', () => {
      const body =
        '## Summary\n<!-- Describe\nyour change -->\nAdded X\n\n\n\n## Testing <!-- how? -->\nRan it';
      expect(stripTemplateComments(body)).toBe('## Summary\nAdded X\n\n## Testing\nRan it');
    });
  });
});
