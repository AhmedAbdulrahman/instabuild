/**
 * Branch Pattern rendering and validation (pure, no I/O).
 *
 * The server builds every Feature branch name from the Project's Branch Pattern;
 * the UI and agents never do. See GLOSSARY: Branch Pattern.
 */

import {
  BRANCH_SLUG_MAX_LENGTH,
  DEFAULT_BRANCH_PATTERN,
  DEFAULT_BRANCH_TYPE,
  DEFAULT_BRANCH_TYPE_MAPPING,
  type BranchNameInput,
  type BranchNameRule,
  type BranchPatternSettings,
} from '@automaker/types';
import { isValidBranchName } from '@automaker/utils';

/** Characters treated as separators between pattern segments */
const SEPARATORS = '-_/.';

/** Sample keys used to tell whether an enforcing rule wants an Issue key */
const SAMPLE_JIRA_KEY = 'ABC-123';
const SAMPLE_NUMERIC_KEY = '123';

/** Default settings used when a Project has none */
export const DEFAULT_BRANCH_PATTERN_SETTINGS: BranchPatternSettings = {
  pattern: DEFAULT_BRANCH_PATTERN,
  typeMapping: DEFAULT_BRANCH_TYPE_MAPPING,
  defaultType: DEFAULT_BRANCH_TYPE,
  enforcingRule: null,
};

/**
 * Turn a Feature title into a lowercase kebab-case slug of at most `maxLength` characters.
 */
export function slugifyBranchTitle(title: string, maxLength = BRANCH_SLUG_MAX_LENGTH): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, maxLength)
    .replace(/-+$/, '');
  return slug || 'untitled';
}

/** Make a value safe as a single branch segment (used for `{type}`) */
function sanitizeSegment(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
}

/**
 * Normalize an Issue key without changing how the tracker writes it.
 * Only strips a leading `#` (GitHub's display form) and surrounding whitespace.
 */
export function normalizeIssueKey(issueKey: string | undefined | null): string {
  if (!issueKey) return '';
  return String(issueKey).trim().replace(/^#/, '').replace(/\s+/g, '-');
}

/**
 * Resolve the `{type}` value from an Issue type through the Project's mapping.
 * Without an Issue type, the default type (`feat`) is used.
 */
export function resolveBranchType(
  issueType: string | undefined | null,
  settings?: Partial<BranchPatternSettings> | null
): string {
  const defaultType = sanitizeSegment(settings?.defaultType || DEFAULT_BRANCH_TYPE) || 'feat';
  if (!issueType || !issueType.trim()) return defaultType;
  const mapping = settings?.typeMapping ?? DEFAULT_BRANCH_TYPE_MAPPING;
  const wanted = issueType.trim().toLowerCase();
  for (const [issueTypeName, branchType] of Object.entries(mapping)) {
    if (issueTypeName.trim().toLowerCase() === wanted && branchType.trim()) {
      return sanitizeSegment(branchType) || defaultType;
    }
  }
  return defaultType;
}

/**
 * Remove the `{key}` placeholder together with one adjacent separator, so a Feature
 * with no Issue leaves no stray `-`, `_` or `/` behind.
 */
function dropKeyPlaceholder(pattern: string): string {
  let result = pattern;
  let index = result.indexOf('{key}');
  while (index !== -1) {
    const before = result[index - 1];
    const after = result[index + 5];
    let start = index;
    let end = index + 5;
    if (after !== undefined && SEPARATORS.includes(after)) {
      // `{key}-{slug}` → `{slug}`, but keep `/` when the key started a path segment
      // and the separator before it is already there (`feat/{key}-{slug}` → `feat/{slug}`)
      end += 1;
    } else if (before !== undefined && SEPARATORS.includes(before)) {
      start -= 1;
    }
    result = result.slice(0, start) + result.slice(end);
    index = result.indexOf('{key}');
  }
  return result;
}

/**
 * Render a Branch Pattern with `{type}`, `{key}`, `{slug}` placeholders.
 * With no Issue key, the key segment is dropped cleanly. A key is never made up.
 */
export function renderBranchPattern(
  pattern: string,
  input: BranchNameInput,
  settings?: Partial<BranchPatternSettings> | null
): string {
  const key = normalizeIssueKey(input.issueKey);
  const type = resolveBranchType(input.issueType, settings);
  const slug = slugifyBranchTitle(input.title || '');

  const template = key ? pattern : dropKeyPlaceholder(pattern);
  const rendered = template
    .replace(/\{type\}/g, type)
    .replace(/\{key\}/g, key)
    .replace(/\{slug\}/g, slug);

  return rendered
    .replace(/\/{2,}/g, '/')
    .replace(/^[-_/.]+/, '')
    .replace(/[-_/.]+$/, '');
}

/** Compile an enforcing rule; returns null for a missing or invalid regex */
export function compileBranchNameRule(rule: BranchNameRule | null | undefined): RegExp | null {
  if (!rule || !rule.regex) return null;
  try {
    return new RegExp(rule.regex, rule.flags);
  } catch {
    return null;
  }
}

/** Check a name against the Project's enforcing rule (passes when there is no usable rule) */
export function checkBranchNameRule(
  name: string,
  rule: BranchNameRule | null | undefined
): boolean {
  const regex = compileBranchNameRule(rule);
  return regex ? regex.test(name) : true;
}

/** Result of building a branch name */
export type BuildBranchNameResult =
  | { ok: true; branchName: string }
  | {
      ok: false;
      /** The rendered (rejected) name */
      branchName: string;
      /** Message to show on the Feature */
      error: string;
      /** True when linking an Issue would make the name pass */
      missingIssueKey: boolean;
    };

/**
 * Build and validate a branch name from the Project's Branch Pattern settings.
 * Fails when the name is not a safe git ref or does not pass the enforcing rule.
 * If the rule requires a key and no Issue is linked, the error asks to link one.
 */
export function buildBranchName(
  input: BranchNameInput,
  settings?: BranchPatternSettings | null
): BuildBranchNameResult {
  const effective = settings?.pattern?.trim()
    ? settings
    : { ...DEFAULT_BRANCH_PATTERN_SETTINGS, ...(settings ?? {}), pattern: DEFAULT_BRANCH_PATTERN };
  const branchName = renderBranchPattern(effective.pattern, input, effective);

  if (!isValidBranchName(branchName)) {
    return {
      ok: false,
      branchName,
      error: `Branch name "${branchName}" is not a valid git branch name. Check the Project's Branch Pattern.`,
      missingIssueKey: false,
    };
  }

  const rule = effective.enforcingRule;
  if (checkBranchNameRule(branchName, rule)) {
    return { ok: true, branchName };
  }

  const hasKey = normalizeIssueKey(input.issueKey) !== '';
  if (!hasKey && effective.pattern.includes('{key}')) {
    const withJiraKey = renderBranchPattern(
      effective.pattern,
      { ...input, issueKey: SAMPLE_JIRA_KEY },
      effective
    );
    const withNumericKey = renderBranchPattern(
      effective.pattern,
      { ...input, issueKey: SAMPLE_NUMERIC_KEY },
      effective
    );
    const jiraPasses = checkBranchNameRule(withJiraKey, rule);
    const numericPasses = checkBranchNameRule(withNumericKey, rule);
    if (jiraPasses || numericPasses) {
      const what = jiraPasses && !numericPasses ? 'a Jira Issue' : 'an Issue';
      return {
        ok: false,
        branchName,
        error: `This Project's branch rule (${rule?.source}) requires an Issue key: link ${what} first.`,
        missingIssueKey: true,
      };
    }
  }

  return {
    ok: false,
    branchName,
    error: `Branch name "${branchName}" does not match this Project's branch rule (${rule?.source}).`,
    missingIssueKey: false,
  };
}

/**
 * Pick a branch name that does not exist yet. The name is returned unchanged when
 * free; otherwise `-2`, `-3`, ... is appended (skipping names that break the rule).
 */
export async function pickAvailableBranchName(
  branchName: string,
  exists: (name: string) => Promise<boolean>,
  rule?: BranchNameRule | null,
  maxAttempts = 50
): Promise<string> {
  if (!(await exists(branchName))) return branchName;
  for (let n = 2; n <= maxAttempts; n++) {
    const candidate = `${branchName}-${n}`;
    if (!checkBranchNameRule(candidate, rule)) continue;
    if (!(await exists(candidate))) return candidate;
  }
  throw new Error(`Could not find a free branch name based on "${branchName}"`);
}
