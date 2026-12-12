/**
 * Map Jira REST v3 issues to the shared Issue shape.
 */

import type { Issue } from '@instabuild/types';
import { adfToMarkdown, extractAcceptanceCriteria } from './adf-to-markdown.js';

/** The subset of a Jira REST v3 issue that Instabuild reads */
export interface JiraRawIssue {
  id: string;
  key: string;
  self?: string;
  fields: {
    summary?: string;
    description?: unknown;
    issuetype?: { name?: string } | null;
    status?: { name?: string; statusCategory?: { key?: string } } | null;
    labels?: string[];
    priority?: { name?: string } | null;
    created?: string;
    updated?: string;
    [field: string]: unknown;
  };
}

export interface JiraMappingOptions {
  /** Normalised site URL, e.g. https://acme.atlassian.net */
  siteUrl: string;
  /** Custom field holding Acceptance Criteria, e.g. customfield_10050 */
  acceptanceCriteriaField?: string;
}

/** Convert a custom field value (ADF, text, list or option) to markdown */
function fieldToMarkdown(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) {
    return value
      .map((item) => fieldToMarkdown(item))
      .filter(Boolean)
      .map((item) => `- ${item}`)
      .join('\n');
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.type === 'string') return adfToMarkdown(obj);
    // Select-list options look like { value: 'x' }
    if (typeof obj.value === 'string') return obj.value.trim();
    if (typeof obj.name === 'string') return obj.name.trim();
  }
  return '';
}

export function mapJiraIssue(raw: JiraRawIssue, options: JiraMappingOptions): Issue<JiraRawIssue> {
  const fields = raw.fields ?? {};
  const description = adfToMarkdown(fields.description);

  const fromField = options.acceptanceCriteriaField
    ? fieldToMarkdown(fields[options.acceptanceCriteriaField])
    : '';
  const acceptanceCriteria =
    fromField || extractAcceptanceCriteria(description) || description || undefined;

  return {
    source: 'jira',
    id: String(raw.id),
    key: raw.key,
    url: `${options.siteUrl}/browse/${encodeURIComponent(raw.key)}`,
    title: (fields.summary ?? '').trim() || raw.key,
    type: fields.issuetype?.name || undefined,
    state: fields.status?.statusCategory?.key === 'done' ? 'closed' : 'open',
    status: fields.status?.name || undefined,
    description,
    acceptanceCriteria,
    labels: Array.isArray(fields.labels) ? fields.labels.filter((l) => typeof l === 'string') : [],
    priority: fields.priority?.name || undefined,
    createdAt: fields.created,
    updatedAt: fields.updated,
    raw,
  };
}
