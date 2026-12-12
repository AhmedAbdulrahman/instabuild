import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import type { Feature } from '@instabuild/types';
import {
  buildPRDescriptionPrompts,
  parsePRDescriptionResponse,
  finalizePRBody,
  loadPRDescriptionContext,
  type PRDescriptionContext,
} from '@/services/pr-description-service.js';
import type { FeatureLoader } from '@/services/feature-loader.js';

const TEMPLATE = [
  '## Description',
  '<!-- Describe your change -->',
  '',
  '## How to test',
  '<!-- Steps for the reviewer -->',
  '',
  '## Checklist',
  '- [ ] Tests added',
  '- [ ] Docs updated',
  '',
].join('\n');

const changes = {
  branchName: 'feature/login',
  baseBranch: 'main',
  commitLog: 'abc123 Add login',
  diff: 'diff --git a/x b/x\n+hello',
};

describe('pr-description-service.ts', () => {
  describe('buildPRDescriptionPrompts', () => {
    it('keeps the default Summary/Changes format when there is no template or Feature', () => {
      const { systemPrompt, userPrompt } = buildPRDescriptionPrompts(changes, {});

      expect(systemPrompt).toContain('## Summary');
      expect(systemPrompt).toContain('## Changes');
      expect(systemPrompt).not.toContain('PR template');
      expect(userPrompt).toBe(
        'Generate a pull request title and description for the following changes.\n\n' +
          'Branch: feature/login\nBase Branch: main\n' +
          '\nCommit History:\nabc123 Add login\n' +
          '\n```diff\ndiff --git a/x b/x\n+hello\n```'
      );
    });

    it('asks the agent to fill the template, keeping headings and checkboxes', () => {
      const context: PRDescriptionContext = {
        template: { id: '.github/pull_request_template.md', name: 'x', content: TEMPLATE },
      };
      const { systemPrompt, userPrompt } = buildPRDescriptionPrompts(changes, context);

      expect(systemPrompt).not.toContain('## Changes\n<Detailed');
      expect(systemPrompt).toMatch(/every heading/i);
      expect(systemPrompt).toMatch(/checkbox/i);
      expect(systemPrompt).toMatch(/HTML comments/i);
      expect(systemPrompt).toMatch(/every section/i);
      expect(userPrompt).toContain('PR template (.github/pull_request_template.md)');
      expect(userPrompt).toContain(TEMPLATE.trim());
    });

    it('includes testing notes from verification and the Acceptance Criteria', () => {
      const context: PRDescriptionContext = {
        template: { id: 't.md', name: 't.md', content: TEMPLATE },
        feature: { title: 'Add login', description: 'Users can log in' },
        testing: { result: 'passed', notes: '- Ran a Playwright login test' },
        acceptanceCriteria: '1. Given a user, when they log in, then they see the dashboard.',
      };
      const { userPrompt } = buildPRDescriptionPrompts(changes, context);

      expect(userPrompt).toContain('Feature: Add login');
      expect(userPrompt).toContain('Users can log in');
      expect(userPrompt).toContain('Automated verification: passed');
      expect(userPrompt).toContain('- Ran a Playwright login test');
      expect(userPrompt).toContain(
        'Acceptance Criteria:\n1. Given a user, when they log in, then they see the dashboard.'
      );
      expect(userPrompt).toMatch(/testing/i);
    });

    it('says when verification did not pass', () => {
      const { userPrompt } = buildPRDescriptionPrompts(changes, {
        testing: { result: 'failed', notes: null },
      });
      expect(userPrompt).toContain('Automated verification: failed');
    });

    it('asks for the Issue references verbatim', () => {
      const { userPrompt } = buildPRDescriptionPrompts(changes, {
        issueReference: { githubIssueNumber: 42, issueKey: 'PROJ-123' },
      });
      expect(userPrompt).toContain('Closes #42');
      expect(userPrompt).toContain('PROJ-123');
    });
  });

  describe('parsePRDescriptionResponse', () => {
    it('reads the title and body markers', () => {
      expect(
        parsePRDescriptionResponse('---TITLE---\nAdd login\n---BODY---\n## Description\nAdded it')
      ).toEqual({ title: 'Add login', body: '## Description\nAdded it' });
    });

    it('skips conversational preamble without markers', () => {
      expect(parsePRDescriptionResponse("Here's the PR:\n# Add login\nBody line")).toEqual({
        title: 'Add login',
        body: 'Body line',
      });
    });
  });

  describe('finalizePRBody', () => {
    it('removes leftover template comments and adds missing Issue references', () => {
      const body = '## Description\n<!-- Describe your change -->\nAdded login';
      expect(
        finalizePRBody(body, {
          template: { id: 't', name: 't', content: TEMPLATE },
          issueReference: { githubIssueNumber: 42 },
        })
      ).toBe('## Description\nAdded login\n\nCloses #42');
    });

    it('leaves comments alone when no template was used', () => {
      expect(finalizePRBody('A <!-- b -->', {})).toBe('A <!-- b -->');
    });
  });

  describe('loadPRDescriptionContext', () => {
    let repo: string;

    beforeEach(async () => {
      repo = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-context-test-'));
      await fs.mkdir(path.join(repo, '.github/PULL_REQUEST_TEMPLATE'), { recursive: true });
      await fs.writeFile(path.join(repo, '.github/PULL_REQUEST_TEMPLATE/bugfix.md'), 'BUG');
      await fs.writeFile(path.join(repo, '.github/PULL_REQUEST_TEMPLATE/feature.md'), TEMPLATE);
    });

    afterEach(async () => {
      await fs.rm(repo, { recursive: true, force: true });
    });

    function loaderWith(features: Feature[], agentOutput: string | null): FeatureLoader {
      return {
        getAll: vi.fn().mockResolvedValue(features),
        getAgentOutput: vi.fn().mockResolvedValue(agentOutput),
      } as unknown as FeatureLoader;
    }

    it('collects the picked template, the Feature on the branch, its testing notes and Issue', async () => {
      const linked: Feature = {
        id: 'issue-42-abc',
        category: 'From GitHub',
        title: 'Add login',
        description: '**From GitHub Issue #42**\n\nAcceptance Criteria:\n1. It logs in',
        branchName: 'feature/login',
      };
      const other: Feature = { id: 'f2', category: 'x', description: 'y', branchName: 'other' };
      const featureLoader = loaderWith(
        [other, linked],
        '### Verification Status\nRan the login test\n<verification>passed</verification>'
      );

      const context = await loadPRDescriptionContext({
        worktreePath: repo,
        projectPath: '/project',
        branchName: 'feature/login',
        templateId: '.github/PULL_REQUEST_TEMPLATE/feature.md',
        featureLoader,
      });

      expect(context.template?.content).toBe(TEMPLATE);
      expect(context.feature).toEqual({
        title: 'Add login',
        description: '**From GitHub Issue #42**\n\nAcceptance Criteria:\n1. It logs in',
      });
      expect(context.acceptanceCriteria).toBe('1. It logs in');
      expect(context.testing).toEqual({ result: 'passed', notes: 'Ran the login test' });
      expect(context.issueReference).toEqual({ githubIssueNumber: 42 });
      expect(featureLoader.getAgentOutput).toHaveBeenCalledWith('/project', 'issue-42-abc');
    });

    it('defaults to the first template and works without a Feature', async () => {
      const context = await loadPRDescriptionContext({ worktreePath: repo, branchName: 'x' });
      expect(context.template?.id).toBe('.github/PULL_REQUEST_TEMPLATE/bugfix.md');
      expect(context.feature).toBeNull();
      expect(context.issueReference).toEqual({});
    });

    it('uses no template when the user chose none', async () => {
      const context = await loadPRDescriptionContext({
        worktreePath: repo,
        branchName: 'x',
        templateId: '',
      });
      expect(context.template).toBeNull();
    });
  });
});
