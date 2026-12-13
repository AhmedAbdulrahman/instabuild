/**
 * Branch Pattern types
 *
 * A Branch Pattern is a Project's rule for naming a Feature's branch, such as
 * `feat/{key}-{slug}`. It is set once per Project and never chosen by an agent.
 * See GLOSSARY: Branch Pattern.
 *
 * Placeholders:
 * - `{type}` – the Issue type mapped through the Project's type mapping (default: Bug → fix, else feat)
 * - `{key}`  – the linked Issue's own key, exactly as its tracker writes it (Jira `PBSDE-1234`, GitHub `123`)
 * - `{slug}` – lowercase kebab-case from the Feature title, at most ~50 characters
 */

/** Where a detected Branch Pattern (or enforcing rule) came from */
export type BranchPatternSource = 'enforcing-rule' | 'instructions' | 'remote-branches' | 'default';

/**
 * A rule the repository enforces on branch names (validate-branch-name config,
 * a husky or lefthook hook, or a CI branch-name check). Generated names are
 * checked against it before a branch is created.
 */
export interface BranchNameRule {
  /** JavaScript regular expression source the whole branch name must match */
  regex: string;
  /** Optional regular expression flags (e.g. 'i') */
  flags?: string;
  /** Human-readable origin, e.g. "package.json (validate-branch-name)" or ".husky/pre-push" */
  source: string;
}

/** Per-Project Branch Pattern settings, stored in `.instabuild/settings.json` */
export interface BranchPatternSettings {
  /** Pattern with `{type}`, `{key}`, `{slug}` placeholders, e.g. `feat/{key}-{slug}` */
  pattern: string;
  /**
   * Maps an Issue type (matched case-insensitively, e.g. "Bug", "Story") to the `{type}` value.
   * Default: `{ bug: 'fix' }`.
   */
  typeMapping?: Record<string, string>;
  /** `{type}` for Issue types not in the mapping, and for Features without an Issue. Default: `feat` */
  defaultType?: string;
  /** The enforcing rule every generated name must pass, if the repository has one */
  enforcingRule?: BranchNameRule | null;
  /** Whether the user has confirmed this pattern in Project settings */
  confirmed?: boolean;
  /** Where the pattern was detected from (for display) */
  detectedFrom?: BranchPatternSource;
  /** Detail about the detection source, e.g. the file name */
  detectedDetail?: string;
}

/** Input used to render a branch name. Decoupled from how a Feature links to its Issue. */
export interface BranchNameInput {
  /** The linked Issue's own key, exactly as its tracker writes it (`PBSDE-1234`, `123`) */
  issueKey?: string;
  /** The linked Issue's type as the tracker names it (`Bug`, `Story`, ...) */
  issueType?: string;
  /** The Feature title */
  title: string;
}

/** Result of detecting a Branch Pattern from a repository */
export interface BranchPatternDetection {
  /** Suggested settings (unconfirmed) */
  settings: BranchPatternSettings;
  /** Which source produced the suggestion */
  source: BranchPatternSource;
  /** Detail about the source (file name, number of branches, ...) */
  detail?: string;
  /** Examples that support the suggestion (branch names, text snippets) */
  evidence?: string[];
}

/** Default pattern for Projects with no setting: reproduces the previous `feature/<slug>` names */
export const DEFAULT_BRANCH_PATTERN = 'feature/{key}-{slug}';

/** Default `{type}` for Issue types not in the mapping and for Features without an Issue */
export const DEFAULT_BRANCH_TYPE = 'feat';

/** Default Issue type → `{type}` mapping */
export const DEFAULT_BRANCH_TYPE_MAPPING: Record<string, string> = { bug: 'fix' };

/** Maximum length of the `{slug}` segment */
export const BRANCH_SLUG_MAX_LENGTH = 50;
