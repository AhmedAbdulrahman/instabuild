/**
 * What a Feature contributes to its pull request description: the Issue it
 * closes, how it was tested, and its Acceptance Criteria.
 */

import type { Feature } from '@instabuild/types';
import { readVerificationResult, type VerificationResult } from './verification-result.js';

/**
 * The outside-tracker Issue a Feature is linked to.
 *
 * `issueKey` is a tracker key such as a Jira `PROJ-123`. A Feature can carry
 * one in an `issueKey` field; it is rendered as-is so the tracker's own
 * integration can link the PR.
 */
export interface IssueReference {
  githubIssueNumber?: number;
  issueKey?: string;
}

export interface TestingNotes {
  /** The agent's reported verification result for the last Run */
  result: VerificationResult;
  /** What the agent said it did to verify the Feature, if anything */
  notes: string | null;
}

const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const ISSUE_FEATURE_ID = /^issue-(\d+)-/;
const ISSUE_IMPORT_LINE = /\*\*From GitHub Issue #(\d+)\*\*/;

export function resolveIssueReference(feature: Feature | null | undefined): IssueReference {
  if (!feature) return {};
  const ref: IssueReference = {};

  if (typeof feature.issueNumber === 'number' && Number.isInteger(feature.issueNumber)) {
    ref.githubIssueNumber = feature.issueNumber;
  } else {
    const match =
      feature.id.match(ISSUE_FEATURE_ID) ?? feature.description?.match(ISSUE_IMPORT_LINE);
    if (match) ref.githubIssueNumber = Number(match[1]);
  }

  if (typeof feature.issueKey === 'string' && ISSUE_KEY.test(feature.issueKey.trim())) {
    ref.issueKey = feature.issueKey.trim();
  }

  return ref;
}

/** The lines a PR body needs so the Issue is linked (and closed, for GitHub) */
export function formatIssueReferences(ref: IssueReference): string[] {
  const lines: string[] = [];
  if (ref.githubIssueNumber !== undefined) lines.push(`Closes #${ref.githubIssueNumber}`);
  if (ref.issueKey) lines.push(ref.issueKey);
  return lines;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Appends any Issue reference the body does not already contain */
export function ensureIssueReferences(body: string, ref: IssueReference): string {
  const missing: string[] = [];

  if (ref.githubIssueNumber !== undefined) {
    const closes = new RegExp(
      `\\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\\s+#${ref.githubIssueNumber}(?!\\d)`,
      'i'
    );
    if (!closes.test(body)) missing.push(`Closes #${ref.githubIssueNumber}`);
  }

  if (ref.issueKey && !new RegExp(`\\b${escapeRegExp(ref.issueKey)}\\b`).test(body)) {
    missing.push(ref.issueKey);
  }

  if (missing.length === 0) return body;
  return `${body.trimEnd()}\n\n${missing.join('\n')}`;
}

/** Content after a heading up to the next heading, rule, or summary end */
function sectionAfter(text: string, headingEnd: number): string {
  const rest = text.slice(headingEnd);
  const end = rest.search(/^\s*(#{1,6}\s|---+\s*$|\*\*[^*\n]+\*\*:?\s*$|<\/summary>)/m);
  return (end === -1 ? rest : rest.slice(0, end)).trim();
}

/**
 * How the last Run was tested: the agent's verification result and the
 * "Verification Status" section it writes in its summary.
 */
export function extractTestingNotes(agentOutput: string | null | undefined): TestingNotes {
  if (!agentOutput) return { result: 'missing', notes: null };

  const headings = [...agentOutput.matchAll(/^#{1,6}\s*Verification Status\s*$/gim)];
  const last = headings.at(-1);
  const notes = last
    ? sectionAfter(agentOutput, last.index! + last[0].length)
        .replace(/<verification>[\s\S]*?<\/verification>/gi, '')
        .trim() || null
    : null;

  return { result: readVerificationResult(agentOutput), notes };
}

const ACCEPTANCE_HEADING =
  /^[ \t]*(?:#{1,6}[ \t]*)?(?:\*\*)?Acceptance Criteria(?:\*\*)?:?(?:\*\*)?[ \t]*$/im;

/** The Feature's Acceptance Criteria, from an explicit field or its description */
export function extractAcceptanceCriteria(feature: Feature | null | undefined): string | null {
  if (!feature) return null;

  const explicit = feature.acceptanceCriteria;
  if (Array.isArray(explicit)) {
    const items = explicit.filter((i): i is string => typeof i === 'string' && !!i.trim());
    if (items.length > 0) return items.map((i) => `- ${i.trim()}`).join('\n');
  } else if (typeof explicit === 'string' && explicit.trim()) {
    return explicit.trim();
  }

  const description = feature.description ?? '';
  const heading = description.match(ACCEPTANCE_HEADING);
  if (!heading) return null;
  return sectionAfter(description, heading.index! + heading[0].length) || null;
}

/** Removes the template's HTML comments (placeholder instructions) from a body */
export function stripTemplateComments(body: string): string {
  return body
    .replace(/[ \t]*<!--[\s\S]*?-->[ \t]*(\r?\n)?/g, (match, newline, offset, whole) => {
      // Keep the line break when the comment followed text on the same line
      const before = whole.slice(0, offset);
      const lineHasText = before.length > 0 && !before.endsWith('\n');
      return lineHasText && newline ? newline : '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
