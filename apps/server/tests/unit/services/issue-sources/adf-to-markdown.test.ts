import { describe, it, expect } from 'vitest';
import {
  adfToMarkdown,
  extractAcceptanceCriteria,
} from '@/services/issue-sources/jira/adf-to-markdown.js';

const doc = (...content: unknown[]) => ({ type: 'doc', version: 1, content });
const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const t = (text: string, marks?: unknown[]) => ({
  type: 'text',
  text,
  ...(marks ? { marks } : {}),
});

describe('adfToMarkdown', () => {
  it('returns an empty string for null, undefined and empty documents', () => {
    expect(adfToMarkdown(null)).toBe('');
    expect(adfToMarkdown(undefined)).toBe('');
    expect(adfToMarkdown(doc())).toBe('');
  });

  it('passes plain strings through (fields that are not ADF)', () => {
    expect(adfToMarkdown('already text')).toBe('already text');
  });

  it('converts paragraphs separated by blank lines', () => {
    expect(adfToMarkdown(doc(p(t('One')), p(t('Two'))))).toBe('One\n\nTwo');
  });

  it('converts text marks', () => {
    const result = adfToMarkdown(
      doc(
        p(
          t('bold', [{ type: 'strong' }]),
          t(' '),
          t('italic', [{ type: 'em' }]),
          t(' '),
          t('code', [{ type: 'code' }]),
          t(' '),
          t('gone', [{ type: 'strike' }]),
          t(' '),
          t('site', [{ type: 'link', attrs: { href: 'https://example.com' } }])
        )
      )
    );
    expect(result).toBe('**bold** _italic_ `code` ~~gone~~ [site](https://example.com)');
  });

  it('converts headings', () => {
    expect(
      adfToMarkdown(doc({ type: 'heading', attrs: { level: 2 }, content: [t('Title')] }))
    ).toBe('## Title');
  });

  it('converts bullet, ordered and nested lists', () => {
    const li = (...content: unknown[]) => ({ type: 'listItem', content });
    const result = adfToMarkdown(
      doc(
        {
          type: 'bulletList',
          content: [
            li(p(t('a'))),
            li(p(t('b')), { type: 'bulletList', content: [li(p(t('b1')))] }),
          ],
        },
        { type: 'orderedList', attrs: { order: 3 }, content: [li(p(t('x'))), li(p(t('y')))] }
      )
    );
    expect(result).toBe('- a\n- b\n  - b1\n\n3. x\n4. y');
  });

  it('converts task lists', () => {
    const result = adfToMarkdown(
      doc({
        type: 'taskList',
        content: [
          { type: 'taskItem', attrs: { state: 'DONE' }, content: [t('done')] },
          { type: 'taskItem', attrs: { state: 'TODO' }, content: [t('todo')] },
        ],
      })
    );
    expect(result).toBe('- [x] done\n- [ ] todo');
  });

  it('converts code blocks, quotes, rules and hard breaks', () => {
    const result = adfToMarkdown(
      doc(
        { type: 'codeBlock', attrs: { language: 'ts' }, content: [t('const a = 1;')] },
        { type: 'blockquote', content: [p(t('quoted'), { type: 'hardBreak' }, t('more'))] },
        { type: 'rule' }
      )
    );
    expect(result).toBe('```ts\nconst a = 1;\n```\n\n> quoted\n> more\n\n---');
  });

  it('converts inline nodes: mention, emoji, status, date, inline card', () => {
    const result = adfToMarkdown(
      doc(
        p(
          { type: 'mention', attrs: { id: 'abc', text: '@Ada' } },
          t(' '),
          { type: 'emoji', attrs: { shortName: ':smile:', text: '😄' } },
          t(' '),
          { type: 'status', attrs: { text: 'BLOCKED' } },
          t(' '),
          { type: 'date', attrs: { timestamp: '1700000000000' } },
          t(' '),
          { type: 'inlineCard', attrs: { url: 'https://acme.atlassian.net/browse/X-1' } }
        )
      )
    );
    expect(result).toBe('@Ada 😄 [BLOCKED] 2023-11-14 <https://acme.atlassian.net/browse/X-1>');
  });

  it('converts tables, using the first row as the header', () => {
    const cell = (type: string, text: string) => ({ type, content: [p(t(text))] });
    const result = adfToMarkdown(
      doc({
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [cell('tableHeader', 'Given'), cell('tableHeader', 'Then')],
          },
          { type: 'tableRow', content: [cell('tableCell', 'a | b'), cell('tableCell', 'c')] },
        ],
      })
    );
    expect(result).toBe('| Given | Then |\n| --- | --- |\n| a \\| b | c |');
  });

  it('renders panels as quotes and keeps unknown nodes’ text', () => {
    const result = adfToMarkdown(
      doc(
        { type: 'panel', attrs: { panelType: 'info' }, content: [p(t('Note'))] },
        { type: 'someFutureNode', content: [p(t('still here'))] }
      )
    );
    expect(result).toBe('> Note\n\nstill here');
  });

  it('marks media it cannot import', () => {
    expect(
      adfToMarkdown(doc({ type: 'mediaSingle', content: [{ type: 'media', attrs: {} }] }))
    ).toBe('_(attachment not imported)_');
  });
});

describe('extractAcceptanceCriteria', () => {
  it('returns the section under an Acceptance Criteria heading', () => {
    const md =
      '## Context\n\nWhy\n\n## Acceptance Criteria\n\n- works\n- fast\n\n## Notes\n\nlater';
    expect(extractAcceptanceCriteria(md)).toBe('- works\n- fast');
  });

  it('accepts a bold or colon-style label', () => {
    expect(extractAcceptanceCriteria('Intro\n\n**Acceptance criteria:**\n- a\n- b')).toBe(
      '- a\n- b'
    );
    expect(extractAcceptanceCriteria('Intro\n\nAcceptance Criteria:\n- a')).toBe('- a');
  });

  it('returns undefined when there is no such section', () => {
    expect(extractAcceptanceCriteria('Just a description')).toBeUndefined();
  });
});
