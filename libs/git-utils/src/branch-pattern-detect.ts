/**
 * Branch Pattern detection.
 *
 * Suggests a Project's Branch Pattern from its repository, in order:
 * 1. Enforcing rules: validate-branch-name config, husky or lefthook hooks, CI branch-name checks
 * 2. Instruction text: CONTRIBUTING.md, AGENTS.md, CLAUDE.md, Copilot instructions
 * 3. Recent remote branch names
 * The user confirms the suggestion once in Project settings.
 */

import path from 'path';
import { secureFs } from '@instabuild/platform';
import {
  DEFAULT_BRANCH_PATTERN,
  DEFAULT_BRANCH_TYPE,
  DEFAULT_BRANCH_TYPE_MAPPING,
  type BranchNameRule,
  type BranchPatternDetection,
  type BranchPatternSettings,
} from '@instabuild/types';
import { execGitCommand } from './exec.js';
import {
  checkBranchNameRule,
  compileBranchNameRule,
  renderBranchPattern,
} from './branch-pattern.js';

// ============================================================================
// Repository access (injectable for tests)
// ============================================================================

/** Minimal read access to a repository, so detection can be tested without git */
export interface RepoReader {
  /** Read a file relative to the repo root; null when it does not exist */
  readFile(relativePath: string): Promise<string | null>;
  /** List entries of a directory relative to the repo root; [] when it does not exist */
  listDir(relativePath: string): Promise<string[]>;
  /** Recent remote branch names, newest first, without the remote prefix */
  listRemoteBranches(): Promise<string[]>;
}

/** Create a RepoReader backed by the file system and git */
export function createRepoReader(projectPath: string): RepoReader {
  return {
    async readFile(relativePath) {
      try {
        const content = await secureFs.readFile(path.join(projectPath, relativePath), 'utf-8');
        return typeof content === 'string' ? content : content.toString('utf-8');
      } catch {
        return null;
      }
    },
    async listDir(relativePath) {
      try {
        return (await secureFs.readdir(path.join(projectPath, relativePath))) as string[];
      } catch {
        return [];
      }
    },
    async listRemoteBranches() {
      try {
        const output = await execGitCommand(
          [
            'for-each-ref',
            '--sort=-committerdate',
            '--count=200',
            '--format=%(refname:short)',
            'refs/remotes',
          ],
          projectPath
        );
        return output
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.includes('/'))
          .map((line) => line.slice(line.indexOf('/') + 1))
          .filter((name) => name && name !== 'HEAD');
      } catch {
        return [];
      }
    },
  };
}

// ============================================================================
// Inference helpers (pure)
// ============================================================================

/** `{type}` values for Features and non-bug Issues, in preference order */
const DEFAULT_TYPE_WORDS = ['feat', 'feature'];
/** `{type}` values for bugs, in preference order */
const BUG_TYPE_WORDS = ['fix', 'bugfix', 'bug', 'hotfix'];
/** Words recognised as a `{type}` prefix in examples */
const TYPE_WORDS = new Set([
  ...DEFAULT_TYPE_WORDS,
  ...BUG_TYPE_WORDS,
  'features',
  'chore',
  'docs',
  'refactor',
  'test',
  'perf',
  'ci',
  'build',
  'style',
  'improvement',
  'enhancement',
  'task',
]);

/** Candidate patterns tried against an enforcing regex, most specific first */
const CANDIDATE_PATTERNS = [
  '{type}/{key}-{slug}',
  '{key}-{slug}',
  '{type}/{key}/{slug}',
  '{key}/{slug}',
  '{type}-{key}-{slug}',
  '{type}/{key}_{slug}',
  '{key}_{slug}',
  '{type}/{slug}',
  '{slug}',
];

const SAMPLE_TITLE = 'Add login page';
const SAMPLE_KEYS = ['ABC-123', '123'];

/** Branch names that say nothing about a naming convention */
const IGNORED_BRANCHES =
  /^(main|master|develop|development|dev|trunk|staging|production|prod|gh-pages|HEAD)$/i;
const IGNORED_BRANCH_PREFIXES =
  /^(dependabot|renovate|release|releases|revert-|snyk|greenkeeper|gh-readonly-queue)/i;

/** Result of reading a single example branch name */
interface ExampleInference {
  pattern: string;
  /** The literal word found in `{type}` position, if any */
  typeWord?: string;
}

/**
 * Infer settings from an enforcing regex by finding the first candidate pattern
 * whose rendered samples (with an Issue key) pass the rule.
 */
export function inferSettingsFromRule(rule: BranchNameRule): BranchPatternSettings | null {
  if (!compileBranchNameRule(rule)) return null;
  for (const pattern of CANDIDATE_PATTERNS) {
    const usesType = pattern.includes('{type}');
    const defaultTypes = usesType ? DEFAULT_TYPE_WORDS : [DEFAULT_BRANCH_TYPE];
    for (const defaultType of defaultTypes) {
      const settings: BranchPatternSettings = {
        pattern,
        defaultType,
        typeMapping: { ...DEFAULT_BRANCH_TYPE_MAPPING },
      };
      const passingKey = SAMPLE_KEYS.find((issueKey) =>
        checkBranchNameRule(
          renderBranchPattern(
            pattern,
            { issueKey, issueType: 'Story', title: SAMPLE_TITLE },
            settings
          ),
          rule
        )
      );
      if (!passingKey) continue;
      if (usesType) {
        const bugType =
          BUG_TYPE_WORDS.find((word) =>
            checkBranchNameRule(
              renderBranchPattern(
                pattern,
                { issueKey: passingKey, issueType: 'Bug', title: SAMPLE_TITLE },
                { ...settings, typeMapping: { bug: word } }
              ),
              rule
            )
          ) ?? defaultType;
        settings.typeMapping = { bug: bugType };
      }
      return { ...settings, enforcingRule: rule };
    }
  }
  return null;
}

/** Canonical placeholder for a free-form placeholder name such as `<ticket-id>` */
function canonicalPlaceholder(name: string): '{type}' | '{key}' | '{slug}' | null {
  const n = name
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-');
  if (/^(type|kind|category|prefix|branch-type|change-type|work-type)$/.test(n)) return '{type}';
  if (
    /^(key|ticket|ticket-id|ticket-number|ticket-key|issue|issue-key|issue-id|issue-number|issue-no|jira|jira-key|jira-id|jira-ticket|jira-issue|id|number|story|story-id|project-key-number)$/.test(
      n
    )
  )
    return '{key}';
  if (
    /^(description|desc|short-description|slug|name|title|summary|feature|feature-name|topic|branch-name|short-desc|short-name|kebab-case-description)$/.test(
      n
    )
  )
    return '{slug}';
  return null;
}

/**
 * Infer a pattern from an example written in documentation or from a real branch name.
 * Accepts placeholder forms (`feature/<ticket>-<description>`, `{type}/{key}-{slug}`)
 * and concrete names (`feat/PROJ-123-add-login`, `PBSDE-1234-fix-login`).
 */
export function inferPatternFromExample(example: string): ExampleInference | null {
  let text = example.trim().replace(/^['"`]+|['"`]+$/g, '');
  if (!text || text.length > 120) return null;

  // Placeholder forms: <name>, {name}, [name], {{name}}
  let hasPlaceholder = false;
  let unknownPlaceholder = false;
  text = text.replace(
    /\{\{?\s*([^{}<>[\]]+?)\s*\}?\}|<\s*([^<>]+?)\s*>|\[\s*([^[\]]+?)\s*\]/g,
    (match, a, b, c) => {
      const canonical = canonicalPlaceholder(a ?? b ?? c ?? '');
      if (!canonical) {
        unknownPlaceholder = true;
        return match;
      }
      hasPlaceholder = true;
      return canonical;
    }
  );
  if (unknownPlaceholder) return null;
  if (/\s/.test(text)) return null;

  if (hasPlaceholder) {
    if (!text.includes('{slug}')) return null;
    if (!/^[A-Za-z0-9{}/_.-]+$/.test(text)) return null;
    // Uppercase keys like PROJ-123 written literally next to placeholders become {key}
    text = text.replace(/\b[A-Z][A-Z0-9]+-(?:\d+|X+|N+|#+)\b/g, '{key}');
    return { pattern: text };
  }

  // Concrete branch name
  let rest = text;
  let prefix = '';
  let typeWord: string | undefined;
  const slash = rest.indexOf('/');
  if (slash !== -1) {
    const first = rest.slice(0, slash);
    if (!TYPE_WORDS.has(first.toLowerCase())) return null;
    typeWord = first.toLowerCase();
    prefix = '{type}/';
    rest = rest.slice(slash + 1);
  }

  const jira = rest.match(/^([A-Z][A-Z0-9]+-\d+)([-_/])([a-z0-9][a-z0-9._-]*)$/);
  if (jira) return { pattern: `${prefix}{key}${jira[2]}{slug}`, typeWord };
  const numeric = rest.match(/^#?(\d+)([-_/])([a-z0-9][a-z0-9._-]*)$/);
  if (numeric) return { pattern: `${prefix}{key}${numeric[2]}{slug}`, typeWord };
  if (prefix && /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(rest)) {
    return { pattern: `${prefix}{slug}`, typeWord };
  }
  return null;
}

/** Turn observed `{type}` words into a default type and bug mapping */
function settingsFromTypeWords(pattern: string, typeWords: string[]): BranchPatternSettings {
  const settings: BranchPatternSettings = {
    pattern,
    defaultType: DEFAULT_BRANCH_TYPE,
    typeMapping: { ...DEFAULT_BRANCH_TYPE_MAPPING },
  };
  if (!pattern.includes('{type}')) return settings;
  const count = (word: string) => typeWords.filter((w) => w === word).length;
  const pick = (words: string[], fallback: string) => {
    let best = fallback;
    let bestCount = 0;
    for (const word of words) {
      if (count(word) > bestCount) {
        best = word;
        bestCount = count(word);
      }
    }
    return best;
  };
  settings.defaultType = pick(DEFAULT_TYPE_WORDS, DEFAULT_BRANCH_TYPE);
  settings.typeMapping = { bug: pick(BUG_TYPE_WORDS, 'fix') };
  return settings;
}

/**
 * Find a branch naming example in instruction text (CONTRIBUTING.md, AGENTS.md, ...).
 * Only lines that talk about branches (or follow a heading about branches) are read.
 */
export function inferFromInstructionText(
  text: string
): { settings: BranchPatternSettings; evidence: string } | null {
  const lines = text.split(/\r?\n/);
  let inBranchSection = false;
  for (const line of lines) {
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      inBranchSection = /branch/i.test(heading[1]);
      continue;
    }
    if (!inBranchSection && !/branch/i.test(line)) continue;

    const candidates: string[] = [];
    for (const match of line.matchAll(/`([^`]+)`/g)) candidates.push(match[1]);
    if (candidates.length === 0) {
      for (const token of line.split(/\s+/)) {
        if (/[/<{]/.test(token) || /^[A-Z][A-Z0-9]+-\d+-/.test(token)) {
          candidates.push(token.replace(/[.,;:)]+$/, '').replace(/^\(/, ''));
        }
      }
    }
    for (const candidate of candidates) {
      const inferred = inferPatternFromExample(candidate);
      if (inferred) {
        return {
          settings: settingsFromTypeWords(
            inferred.pattern,
            inferred.typeWord ? [inferred.typeWord] : []
          ),
          evidence: candidate,
        };
      }
    }
  }
  return null;
}

/**
 * Infer a pattern from recent remote branch names: the most common shape wins
 * when it covers at least two branches and a third of the readable names.
 */
export function inferFromBranchNames(
  branchNames: string[]
): { settings: BranchPatternSettings; evidence: string[] } | null {
  const counts = new Map<string, { count: number; examples: string[]; typeWords: string[] }>();
  let considered = 0;
  for (const name of branchNames) {
    if (IGNORED_BRANCHES.test(name) || IGNORED_BRANCH_PREFIXES.test(name)) continue;
    considered++;
    const inferred = inferPatternFromExample(name);
    if (!inferred) continue;
    const entry = counts.get(inferred.pattern) ?? { count: 0, examples: [], typeWords: [] };
    entry.count++;
    if (entry.examples.length < 5) entry.examples.push(name);
    if (inferred.typeWord) entry.typeWords.push(inferred.typeWord);
    counts.set(inferred.pattern, entry);
  }

  let best: [string, { count: number; examples: string[]; typeWords: string[] }] | null = null;
  for (const entry of counts) {
    if (!best || entry[1].count > best[1].count) best = entry;
  }
  if (!best || best[1].count < 2 || best[1].count < considered / 3) return null;
  return {
    settings: settingsFromTypeWords(best[0], best[1].typeWords),
    evidence: best[1].examples,
  };
}

// ============================================================================
// Enforcing rule extraction
// ============================================================================

/** Default pattern of the validate-branch-name package */
const VALIDATE_BRANCH_NAME_DEFAULT = '^(master|main|develop){1}$|^(feature|fix|hotfix|release)/.+$';

/** Convert POSIX bracket classes used in shell regexes to JavaScript equivalents */
function posixToJs(regex: string): string {
  return regex
    .replace(/\[:alnum:\]/g, 'A-Za-z0-9')
    .replace(/\[:alpha:\]/g, 'A-Za-z')
    .replace(/\[:digit:\]/g, '0-9')
    .replace(/\[:lower:\]/g, 'a-z')
    .replace(/\[:upper:\]/g, 'A-Z')
    .replace(/\[:space:\]/g, '\\s');
}

/**
 * Extract anchored regular expressions (starting with `^`) from a hook script or CI file.
 * Handles quoted strings, bash `=~` operands and regex literals.
 */
export function extractRegexCandidates(text: string): string[] {
  const found: string[] = [];
  const push = (raw: string, unescape: boolean) => {
    let value = raw.trim();
    if (unescape) value = value.replace(/\\\\/g, '\\');
    if (value.startsWith('/') && value.lastIndexOf('/') > 0) {
      value = value.slice(1, value.lastIndexOf('/'));
    }
    if (!value.startsWith('^')) return;
    value = posixToJs(value);
    try {
      new RegExp(value);
    } catch {
      return;
    }
    if (!found.includes(value)) found.push(value);
  };

  for (const match of text.matchAll(/'([^'\n]*)'/g)) push(match[1], false);
  for (const match of text.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)) push(match[1], true);
  for (const match of text.matchAll(/=~\s*([^\s'"\]]+)/g)) push(match[1], false);
  for (const match of text.matchAll(/(?:regex|pattern)\s*:\s*([^\s'"#][^\n#]*)/gi)) {
    push(match[1], false);
  }
  return found;
}

/** Whether a hook or CI file is about branch names */
function mentionsBranchName(text: string): boolean {
  return /branch|head_ref|GITHUB_HEAD_REF|CI_COMMIT_REF_NAME|BITBUCKET_BRANCH|rev-parse --abbrev-ref/i.test(
    text
  );
}

/** Read validate-branch-name config (package.json key or rc file) */
async function readValidateBranchNameConfig(
  reader: RepoReader
): Promise<{ rule: BranchNameRule; configured: boolean } | null> {
  const pkgText = await reader.readFile('package.json');
  let usesPackage = false;
  if (pkgText) {
    try {
      const pkg = JSON.parse(pkgText) as Record<string, unknown>;
      const config = pkg['validate-branch-name'] as { pattern?: string } | undefined;
      if (config?.pattern) {
        return {
          rule: { regex: config.pattern, source: 'package.json (validate-branch-name)' },
          configured: true,
        };
      }
      const deps = {
        ...(pkg.dependencies as Record<string, string> | undefined),
        ...(pkg.devDependencies as Record<string, string> | undefined),
      };
      usesPackage = 'validate-branch-name' in deps;
    } catch {
      // ignore malformed package.json
    }
  }

  for (const file of [
    '.validate-branch-namerc',
    '.validate-branch-namerc.json',
    '.validate-branch-namerc.js',
    '.validate-branch-namerc.cjs',
    'validate-branch-name.config.js',
  ]) {
    const text = await reader.readFile(file);
    if (!text) continue;
    let pattern: string | undefined;
    try {
      pattern = (JSON.parse(text) as { pattern?: string }).pattern;
    } catch {
      const literal =
        text.match(/pattern\s*:\s*'((?:[^'\\]|\\.)*)'/) ??
        text.match(/pattern\s*:\s*"((?:[^"\\]|\\.)*)"/) ??
        text.match(/pattern\s*:\s*\/(.+)\/[a-z]*\s*[,}\n]/);
      pattern = literal?.[1]?.replace(/\\\\/g, '\\');
    }
    if (pattern) {
      return {
        rule: { regex: pattern, source: `${file} (validate-branch-name)` },
        configured: true,
      };
    }
  }

  if (usesPackage) {
    return {
      rule: {
        regex: VALIDATE_BRANCH_NAME_DEFAULT,
        source: 'validate-branch-name (default pattern)',
      },
      configured: false,
    };
  }
  return null;
}

/** Find a branch-name rule in a hook script or CI file */
async function ruleFromScript(
  reader: RepoReader,
  relativePath: string,
  text: string
): Promise<BranchNameRule | null> {
  if (/validate-branch-name/.test(text)) {
    const inline = text.match(/validate-branch-name[^\n]*?(?:-r|--regExp)\s+(['"])(.+?)\1/);
    if (inline) return { regex: inline[2], source: `${relativePath} (validate-branch-name)` };
    const config = await readValidateBranchNameConfig(reader);
    if (config) return config.rule;
    return {
      regex: VALIDATE_BRANCH_NAME_DEFAULT,
      source: `${relativePath} (validate-branch-name)`,
    };
  }
  if (!mentionsBranchName(text)) return null;
  const [regex] = extractRegexCandidates(text);
  return regex ? { regex, source: relativePath } : null;
}

/**
 * Find the repository's enforcing branch-name rule, if any:
 * validate-branch-name config, husky hooks, lefthook config, then CI files.
 */
export async function detectEnforcingRule(reader: RepoReader): Promise<BranchNameRule | null> {
  const validate = await readValidateBranchNameConfig(reader);
  if (validate?.configured) return validate.rule;

  const hookFiles: string[] = [];
  for (const entry of await reader.listDir('.husky')) {
    if (entry !== '_' && !entry.startsWith('.')) hookFiles.push(`.husky/${entry}`);
  }
  hookFiles.push('lefthook.yml', 'lefthook.yaml', '.lefthook.yml', '.lefthook.yaml');
  for (const file of hookFiles) {
    const text = await reader.readFile(file);
    if (!text) continue;
    const rule = await ruleFromScript(reader, file, text);
    if (rule) return rule;
  }

  const ciFiles: string[] = [];
  for (const entry of await reader.listDir('.github/workflows')) {
    if (/\.ya?ml$/.test(entry)) ciFiles.push(`.github/workflows/${entry}`);
  }
  ciFiles.push(
    '.gitlab-ci.yml',
    'bitbucket-pipelines.yml',
    '.circleci/config.yml',
    'azure-pipelines.yml'
  );
  for (const file of ciFiles) {
    const text = await reader.readFile(file);
    if (!text) continue;
    const rule = await ruleFromScript(reader, file, text);
    if (rule) return rule;
  }

  // validate-branch-name installed with its default pattern
  return validate?.rule ?? null;
}

/** Instruction files read for branch naming guidance, in order */
export const BRANCH_INSTRUCTION_FILES = [
  'CONTRIBUTING.md',
  '.github/CONTRIBUTING.md',
  'docs/CONTRIBUTING.md',
  'AGENTS.md',
  'CLAUDE.md',
  '.github/copilot-instructions.md',
];

// ============================================================================
// Detection entry point
// ============================================================================

/**
 * Detect a Branch Pattern for a repository. Never throws; falls back to the default pattern.
 */
export async function detectBranchPattern(
  projectPathOrReader: string | RepoReader
): Promise<BranchPatternDetection> {
  const reader =
    typeof projectPathOrReader === 'string'
      ? createRepoReader(projectPathOrReader)
      : projectPathOrReader;

  // 1. Enforcing rules
  const rule = await detectEnforcingRule(reader);
  if (rule) {
    const fromRule = inferSettingsFromRule(rule);
    if (fromRule) {
      return {
        settings: {
          ...fromRule,
          confirmed: false,
          detectedFrom: 'enforcing-rule',
          detectedDetail: rule.source,
        },
        source: 'enforcing-rule',
        detail: rule.source,
        evidence: [rule.regex],
      };
    }
  }

  // 2. Instruction text
  for (const file of BRANCH_INSTRUCTION_FILES) {
    const text = await reader.readFile(file);
    if (!text) continue;
    const found = inferFromInstructionText(text);
    if (found) {
      return {
        settings: {
          ...found.settings,
          enforcingRule: rule,
          confirmed: false,
          detectedFrom: 'instructions',
          detectedDetail: file,
        },
        source: 'instructions',
        detail: file,
        evidence: [found.evidence],
      };
    }
  }

  // 3. Recent remote branch names
  const fromBranches = inferFromBranchNames(await reader.listRemoteBranches());
  if (fromBranches) {
    const detail = `${fromBranches.evidence.length}+ recent remote branches`;
    return {
      settings: {
        ...fromBranches.settings,
        enforcingRule: rule,
        confirmed: false,
        detectedFrom: 'remote-branches',
        detectedDetail: detail,
      },
      source: 'remote-branches',
      detail,
      evidence: fromBranches.evidence,
    };
  }

  return {
    settings: {
      pattern: DEFAULT_BRANCH_PATTERN,
      defaultType: DEFAULT_BRANCH_TYPE,
      typeMapping: { ...DEFAULT_BRANCH_TYPE_MAPPING },
      enforcingRule: rule,
      confirmed: false,
      detectedFrom: 'default',
    },
    source: 'default',
  };
}
