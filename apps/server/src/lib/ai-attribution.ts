/**
 * Keeps AI attribution out of everything Instabuild writes (ADR 0004).
 *
 * Agents' CLIs add `Co-Authored-By: Claude ...` trailers and "Generated with ..." footers by
 * default. Providers that can turn this off are configured to (see the provider docs); this strips
 * whatever still gets through, from commit messages and pull request bodies the server creates.
 * Co-author lines for people are kept.
 */

/**
 * Tells an Agent not to write attribution itself. Used for providers that have no setting for it
 * (the stripping below is still the safety net).
 */
export const NO_AI_ATTRIBUTION_INSTRUCTION = [
  '## Commit and pull request attribution',
  'Never add AI attribution anywhere you write. In commit messages, pull request titles and bodies, and comments:',
  '- Do not add `Co-Authored-By:` lines that name an AI tool or model (Claude, Copilot, Codex, Gemini, Cursor, etc.).',
  '- Do not add "Generated with ..." or similar lines, or robot emoji credits.',
  'Write commit messages as plain descriptions of the change.',
].join('\n');

/** Claude Code settings that turn off its commit and pull request attribution */
export const CLAUDE_NO_ATTRIBUTION_SETTINGS = {
  attribution: { commit: '', pr: '' },
  includeCoAuthoredBy: false,
} as const;

/** Names of AI tools and vendors. Matched as whole words, case-insensitive. */
const AI_TOOL_NAMES = [
  'claude',
  'claude code',
  'anthropic',
  'copilot',
  'github copilot',
  'openai',
  'chatgpt',
  'gpt',
  'codex',
  'gemini',
  'google ai',
  'cursor',
  'cursor agent',
  'windsurf',
  'codeium',
  'devin',
  'aider',
  'opencode',
  'amazon q',
  'sourcegraph cody',
  'tabnine',
  'jules',
  'grok',
  'deepseek',
  'mistral',
  'llama',
  'qwen',
  'glm',
  'z.ai',
];

const AI_TOOL_PATTERN = new RegExp(
  `(?<![\\w])(?:${AI_TOOL_NAMES.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w])`,
  'i'
);

const CO_AUTHOR_LINE = /^\s*co-authored-by\s*:(.*)$/i;
const GENERATED_LINE = /^[\s>*_\-\u{1F916}\u{2728}]*generated\s+(?:with|by|using)\b(.*)$/iu;
const ROBOT = /\u{1F916}/u;

/** True for a `Co-Authored-By:` line that names an AI tool (a person's line is not) */
export function isAiCoAuthorLine(line: string): boolean {
  const match = CO_AUTHOR_LINE.exec(line);
  return !!match && AI_TOOL_PATTERN.test(match[1]);
}

/** True for a "Generated with ..." footer that names an AI tool or carries the robot emoji */
export function isGeneratedWithLine(line: string): boolean {
  const match = GENERATED_LINE.exec(line);
  if (!match) return false;
  return ROBOT.test(line) || AI_TOOL_PATTERN.test(match[1]);
}

/**
 * Remove AI co-author trailers and "Generated with ..." lines from a commit message or PR body.
 * Everything else, including co-author lines for people, is kept as is.
 */
export function stripAiAttribution(text: string): string {
  if (!text) return text;
  const kept = text
    .split(/\r?\n/)
    .filter((line) => !isAiCoAuthorLine(line) && !isGeneratedWithLine(line));
  // Dropping a trailer block can leave blank lines at the end
  while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop();
  const hadTrailingNewline = /\n$/.test(text);
  return kept.join('\n') + (hadTrailingNewline && kept.length > 0 ? '\n' : '');
}
