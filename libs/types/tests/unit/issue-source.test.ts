import { describe, it, expect } from 'vitest';
import {
  getIssueFeatureId,
  getFeatureIssueLink,
  getFeatureBranchIssueRef,
  ISSUE_SOURCE_IDS,
  resolveJiraTransitionName,
} from '@instabuild/types';

describe('issue-source.ts', () => {
  describe('resolveJiraTransitionName', () => {
    it('falls back to the defaults', () => {
      expect(resolveJiraTransitionName(undefined, 'inProgress')).toBe('In Progress');
      expect(resolveJiraTransitionName({}, 'inReview')).toBe('In Review');
      expect(resolveJiraTransitionName({ done: '  ' }, 'done')).toBe('Done');
    });

    it("uses the Project's own transition name", () => {
      expect(resolveJiraTransitionName({ done: ' Released ' }, 'done')).toBe('Released');
    });
  });

  describe('getIssueFeatureId', () => {
    it('is deterministic for the same Issue', () => {
      expect(getIssueFeatureId('jira', '10001')).toBe(getIssueFeatureId('jira', '10001'));
    });

    it('differs between sources for the same tracker ID', () => {
      expect(getIssueFeatureId('jira', '42')).not.toBe(getIssueFeatureId('github', '42'));
    });

    it('produces a path-safe ID', () => {
      expect(getIssueFeatureId('jira', '../evil/10001')).toBe('issue-jira-___evil_10001');
    });
  });

  describe('getFeatureIssueLink', () => {
    it('returns the link fields of a linked Feature', () => {
      expect(
        getFeatureIssueLink({
          issueSource: 'jira',
          issueId: '10001',
          issueKey: 'PBSDE-1234',
          issueUrl: 'https://acme.atlassian.net/browse/PBSDE-1234',
          issueType: 'Story',
        })
      ).toEqual({
        issueSource: 'jira',
        issueId: '10001',
        issueKey: 'PBSDE-1234',
        issueUrl: 'https://acme.atlassian.net/browse/PBSDE-1234',
        issueType: 'Story',
      });
    });

    it('returns null for a Feature not linked to an Issue', () => {
      expect(getFeatureIssueLink({})).toBeNull();
    });

    it('returns null for an unknown source', () => {
      expect(
        getFeatureIssueLink({ issueSource: 'trello', issueId: '1', issueKey: 'X' })
      ).toBeNull();
    });

    it('lists both Issue sources', () => {
      expect(ISSUE_SOURCE_IDS).toEqual(['github', 'jira']);
    });
  });
});

describe('getFeatureBranchIssueRef', () => {
  it('uses the Issue link first', () => {
    expect(
      getFeatureBranchIssueRef({
        id: 'issue-7-abc',
        issueSource: 'jira',
        issueId: '10001',
        issueKey: 'PBSDE-1234',
        issueUrl: 'https://x/browse/PBSDE-1234',
        issueType: 'Bug',
      })
    ).toEqual({ issueKey: 'PBSDE-1234', issueType: 'Bug' });
  });

  it('falls back to the GitHub id prefix', () => {
    expect(getFeatureBranchIssueRef({ id: 'issue-42-abc' })).toEqual({ issueKey: '42' });
  });

  it('has no key for a Feature with no Issue', () => {
    expect(getFeatureBranchIssueRef({ id: 'feature-1' })).toEqual({});
    expect(getFeatureBranchIssueRef(null)).toEqual({});
  });
});
