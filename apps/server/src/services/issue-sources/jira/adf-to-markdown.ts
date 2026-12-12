/**
 * Atlassian Document Format (ADF) to markdown.
 *
 * Jira Cloud's REST API v3 returns rich-text fields (description, rich-text
 * custom fields) as ADF JSON. Features store markdown, so imported Issues are
 * converted here. Unknown nodes keep their text so nothing silently vanishes.
 * https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/
 */

interface AdfMark {
  type: string;
  attrs?: Record<string, unknown>;
}

interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: AdfMark[];
  content?: AdfNode[];
}

const ATTACHMENT_PLACEHOLDER = '_(attachment not imported)_';

function isAdfNode(value: unknown): value is AdfNode {
  return typeof value === 'object' && value !== null && typeof (value as AdfNode).type === 'string';
}

function attr(node: AdfNode, name: string): string | undefined {
  const value = node.attrs?.[name];
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return undefined;
}

function applyMarks(text: string, marks: AdfMark[] | undefined): string {
  if (!marks?.length || !text) return text;
  // Code first so other marks wrap it, and link last so it wraps everything
  const order = ['code', 'strike', 'em', 'strong', 'link'];
  const sorted = [...marks].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
  let out = text;
  for (const mark of sorted) {
    switch (mark.type) {
      case 'code':
        out = `\`${out}\``;
        break;
      case 'strike':
        out = `~~${out}~~`;
        break;
      case 'em':
        out = `_${out}_`;
        break;
      case 'strong':
        out = `**${out}**`;
        break;
      case 'link': {
        const href = typeof mark.attrs?.href === 'string' ? mark.attrs.href : '';
        if (href) out = `[${out}](${href})`;
        break;
      }
      default:
        // underline, textColor, subsup, alignment... have no markdown form
        break;
    }
  }
  return out;
}

function formatDate(timestamp: string | undefined): string {
  if (!timestamp) return '';
  const ms = Number(timestamp);
  if (!Number.isFinite(ms)) return timestamp;
  return new Date(ms).toISOString().slice(0, 10);
}

/** Render inline content (text and inline nodes) to a single markdown string */
function renderInline(nodes: AdfNode[] | undefined): string {
  if (!nodes) return '';
  return nodes.map(renderInlineNode).join('');
}

function renderInlineNode(node: AdfNode): string {
  switch (node.type) {
    case 'text':
      return applyMarks(node.text ?? '', node.marks);
    case 'hardBreak':
      return '\n';
    case 'mention':
      return attr(node, 'text') ?? '@unknown';
    case 'emoji':
      return attr(node, 'text') ?? attr(node, 'shortName') ?? '';
    case 'status':
      return `[${attr(node, 'text') ?? ''}]`;
    case 'date':
      return formatDate(attr(node, 'timestamp'));
    case 'inlineCard': {
      const url = attr(node, 'url');
      return url ? `<${url}>` : '';
    }
    case 'media':
    case 'mediaInline':
      return ATTACHMENT_PLACEHOLDER;
    default:
      if (node.content) return renderInline(node.content);
      return node.text ?? '';
  }
}

function prefixLines(text: string, first: string, rest: string): string {
  return text
    .split('\n')
    .map((line, i) => (i === 0 ? first + line : line ? rest + line : rest.trimEnd()))
    .join('\n');
}

function renderListItem(item: AdfNode, marker: string): string {
  const indent = ' '.repeat(marker.length);
  const body = renderBlocks(item.content, '\n');
  return prefixLines(body, marker, indent);
}

function renderTable(node: AdfNode): string {
  const rows = (node.content ?? []).filter((row) => row.type === 'tableRow');
  if (rows.length === 0) return '';
  const cells = rows.map((row) =>
    (row.content ?? []).map((cell) =>
      renderBlocks(cell.content, ' ').replace(/\n+/g, ' ').replace(/\|/g, '\\|').trim()
    )
  );
  const width = Math.max(...cells.map((r) => r.length));
  const line = (r: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`;
  const [header, ...body] = cells;
  return [line(header), `| ${Array(width).fill('---').join(' | ')} |`, ...body.map(line)].join(
    '\n'
  );
}

function renderBlock(node: AdfNode): string {
  switch (node.type) {
    case 'paragraph':
      return renderInline(node.content);
    case 'heading': {
      const level = Math.min(Math.max(Number(node.attrs?.level) || 1, 1), 6);
      return `${'#'.repeat(level)} ${renderInline(node.content)}`;
    }
    case 'bulletList':
      return (node.content ?? []).map((item) => renderListItem(item, '- ')).join('\n');
    case 'orderedList': {
      const start = Number(node.attrs?.order) || 1;
      return (node.content ?? [])
        .map((item, i) => renderListItem(item, `${start + i}. `))
        .join('\n');
    }
    case 'taskList':
      return (node.content ?? [])
        .map((item) => {
          if (item.type === 'taskList') return prefixLines(renderBlock(item), '  ', '  ');
          const done = attr(item, 'state') === 'DONE';
          return prefixLines(renderInline(item.content), done ? '- [x] ' : '- [ ] ', '      ');
        })
        .join('\n');
    case 'codeBlock': {
      const language = attr(node, 'language') ?? '';
      const code = (node.content ?? []).map((n) => n.text ?? '').join('');
      return `\`\`\`${language}\n${code}\n\`\`\``;
    }
    case 'blockquote':
    case 'panel':
      return prefixLines(renderBlocks(node.content), '> ', '> ');
    case 'rule':
      return '---';
    case 'table':
      return renderTable(node);
    case 'expand':
    case 'nestedExpand': {
      const title = attr(node, 'title');
      const body = renderBlocks(node.content);
      return title ? `**${title}**\n\n${body}` : body;
    }
    case 'mediaSingle':
    case 'mediaGroup':
    case 'media':
      return ATTACHMENT_PLACEHOLDER;
    case 'blockCard':
    case 'embedCard': {
      const url = attr(node, 'url');
      return url ? `<${url}>` : '';
    }
    case 'text':
    case 'hardBreak':
    case 'mention':
    case 'emoji':
    case 'status':
    case 'date':
    case 'inlineCard':
      return renderInlineNode(node);
    default:
      // Unknown block: keep whatever text it holds
      if (node.content) return renderBlocks(node.content);
      return node.text ?? '';
  }
}

function renderBlocks(nodes: AdfNode[] | undefined, separator = '\n\n'): string {
  if (!nodes) return '';
  return nodes
    .map(renderBlock)
    .filter((block) => block.trim() !== '')
    .join(separator);
}

/**
 * Convert an ADF document (or any ADF node) to markdown.
 * Strings are returned unchanged (some fields are plain text); anything else gives ''.
 */
export function adfToMarkdown(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (!isAdfNode(value)) return '';
  const markdown = value.type === 'doc' ? renderBlocks(value.content) : renderBlock(value);
  return markdown.replace(/\n{3,}/g, '\n\n').trim();
}

const AC_LABEL = /^\s*(#{1,6}\s*)?(\*\*|__)?\s*acceptance\s+criteria\s*:?\s*(\*\*|__)?\s*:?\s*$/i;
const HEADING = /^\s*#{1,6}\s+\S/;
const BOLD_LABEL = /^\s*(\*\*|__)[^*_]+(\*\*|__)\s*:?\s*$/;

/**
 * Find an "Acceptance Criteria" section in markdown and return its body.
 * The section ends at the next heading or bold label line. Returns undefined
 * when there is no such section, so callers can fall back to the whole text.
 */
export function extractAcceptanceCriteria(markdown: string): string | undefined {
  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => AC_LABEL.test(line));
  if (start === -1) return undefined;
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (HEADING.test(line) || BOLD_LABEL.test(line)) break;
    body.push(line);
  }
  const section = body.join('\n').trim();
  return section || undefined;
}
