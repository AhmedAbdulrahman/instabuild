/**
 * Issue sources
 *
 * An Issue is a work item from an outside tracker (GitHub Issues, Jira). A
 * Feature can be created from an Issue and stays linked to it. The tracker
 * stays the source of the Issue's content: Instabuild reads it and never
 * writes edits back (see docs/adr/0003-rest-for-sync-mcp-for-agents.md).
 *
 * Each tracker is one server-side IssueSource behind the shared interface
 * below. Reporting progress back to a tracker (moving a Jira Issue through
 * its workflow as the Feature progresses) is a separate server service that
 * uses the same credentials (see JiraTransitionMapping and FeatureIssueSync).
 */

/** Trackers Instabuild can read Issues from */
export type IssueSourceId = 'github' | 'jira';

/** All known Issue source IDs */
export const ISSUE_SOURCE_IDS: readonly IssueSourceId[] = ['github', 'jira'] as const;

/**
 * Fields on a Feature that link it to the Issue it was created from.
 *
 * The Branch Pattern uses `issueKey` (as `{key}`) and may use `issueType`.
 */
export interface FeatureIssueLink {
  /** Which tracker the Issue lives in */
  issueSource: IssueSourceId;
  /** The tracker's stable ID for the Issue (Jira's numeric ID, GitHub's issue number) */
  issueId: string;
  /** The Issue's key exactly as the tracker writes it, e.g. `PBSDE-1234`, or `42` for GitHub */
  issueKey: string;
  /** Link to the Issue in its tracker */
  issueUrl: string;
  /** The tracker's type for the Issue, e.g. `Story`, `Bug`, `Task` */
  issueType?: string;
}

/**
 * An Issue as read from its tracker, normalised across trackers.
 *
 * `raw` keeps the tracker's own shape so source-specific routes (such as the
 * GitHub Issues view) can keep returning exactly what they returned before.
 */
export interface Issue<TRaw = unknown> {
  source: IssueSourceId;
  /** Stable tracker ID (see FeatureIssueLink.issueId) */
  id: string;
  /** Key as the tracker writes it (see FeatureIssueLink.issueKey) */
  key: string;
  url: string;
  title: string;
  /** Tracker issue type, e.g. `Story` */
  type?: string;
  /** Whether the tracker considers the Issue open or finished */
  state: 'open' | 'closed';
  /** The tracker's own status name, e.g. `In Progress` */
  status?: string;
  /** Description as markdown */
  description: string;
  /** Acceptance Criteria as markdown, when the tracker provides them */
  acceptanceCriteria?: string;
  labels: string[];
  /** Tracker priority name, e.g. `High` */
  priority?: string;
  /** ISO timestamp */
  createdAt?: string;
  /** ISO timestamp of the tracker's last change to the Issue */
  updatedAt?: string;
  raw: TRaw;
}

/** What an Issue source call is about */
export interface IssueSourceContext {
  projectPath: string;
}

/** Machine-readable reasons an Issue source call can fail */
export type IssueSourceErrorCode =
  | 'not_configured'
  | 'invalid_config'
  | 'unauthorized'
  | 'not_found'
  | 'rate_limited'
  | 'request_failed';

/** Result of checking that an Issue source can be reached with its settings and credentials */
export interface IssueSourceConnection {
  ok: boolean;
  /** Set when `ok` is false */
  code?: IssueSourceErrorCode;
  /** Human-readable explanation, safe to show in the UI (never contains credentials) */
  message?: string;
  /** Who the credentials belong to, when known (e.g. the Jira account's display name) */
  account?: string;
}

/**
 * A tracker that Issues are read from.
 *
 * Implementations live in the server (apps/server/src/services/issue-sources).
 */
export interface IssueSource<TRaw = unknown> {
  readonly id: IssueSourceId;
  /** Name shown to people, e.g. `Jira` */
  readonly displayName: string;
  /** Whether the Project has this source set up (settings and credentials present) */
  isConfigured(ctx: IssueSourceContext): Promise<boolean>;
  /** Check settings and credentials against the tracker */
  checkConnection(ctx: IssueSourceContext): Promise<IssueSourceConnection>;
  /**
   * The Issues this source offers the Project.
   * GitHub: open then closed Issues. Jira: Issues in the active sprint.
   * Throws IssueSourceError (server) on failure.
   */
  listIssues(ctx: IssueSourceContext): Promise<Issue<TRaw>[]>;
}

/** Per-Project Jira settings (stored in .instabuild/settings.json; no secrets here) */
export interface JiraProjectSettings {
  /** Jira Cloud site, e.g. `https://your-team.atlassian.net` */
  siteUrl: string;
  /** Jira project key, e.g. `PBSDE`. Required unless `boardId` is set. */
  projectKey?: string;
  /** Scrum board ID; when set, the active sprint is read from this board */
  boardId?: number;
  /**
   * Custom field holding Acceptance Criteria, e.g. `customfield_10050`.
   * When unset (or empty on an Issue) the description is used.
   */
  acceptanceCriteriaField?: string;
  /**
   * Names of the board's own Jira transitions for each lifecycle step.
   * Unset steps use DEFAULT_JIRA_TRANSITIONS.
   */
  transitions?: JiraTransitionMapping;
}

/** Steps of the Feature lifecycle that are reported to the linked Jira Issue */
export type IssueSyncStep = 'inProgress' | 'inReview' | 'done';

/** All sync steps, in lifecycle order */
export const ISSUE_SYNC_STEPS: readonly IssueSyncStep[] = [
  'inProgress',
  'inReview',
  'done',
] as const;

/**
 * Per-Project mapping from Instabuild's steps to the board's Jira transition names
 * (workflows differ between boards).
 * - inProgress: a Run starts
 * - inReview: the Feature's pull request is opened
 * - done: the pull request is merged (an opened PR is not a Merge)
 */
export type JiraTransitionMapping = Partial<Record<IssueSyncStep, string>>;

/** Used for any step the Project has not mapped */
export const DEFAULT_JIRA_TRANSITIONS: Readonly<Record<IssueSyncStep, string>> = {
  inProgress: 'In Progress',
  inReview: 'In Review',
  done: 'Done',
};

/** The transition name to use for a step: the Project's mapping, else the default */
export function resolveJiraTransitionName(
  mapping: JiraTransitionMapping | undefined,
  step: IssueSyncStep
): string {
  return mapping?.[step]?.trim() || DEFAULT_JIRA_TRANSITIONS[step];
}

/**
 * Progress reported to a Feature's Jira Issue. Kept on the Feature so each step
 * is reported once and a failure is visible on the Feature instead of lost.
 */
export interface FeatureIssueSync {
  /** ISO time each step was reported to Jira */
  inProgress?: string;
  inReview?: string;
  done?: string;
  /** The latest step that could not be reported; cleared when a later sync succeeds */
  error?: {
    step: IssueSyncStep;
    message: string;
    /** ISO time of the failed attempt */
    at: string;
  };
}

/** Per-Project Issue source settings */
export interface ProjectIssueSourceSettings {
  jira?: JiraProjectSettings;
}

/** Jira Cloud credentials (stored in DATA_DIR/credentials.json) */
export interface JiraCredentials {
  /** Atlassian account email */
  email: string;
  /** Atlassian API token (id.atlassian.com > Security > API tokens) */
  apiToken: string;
}

/** Outcome of importing a source's Issues as Features */
export interface IssueImportResult {
  source: IssueSourceId;
  /** True when the source is not set up for this Project; nothing was read */
  skipped: boolean;
  /** Number of Issues the source returned */
  total: number;
  /** Feature IDs created for Issues seen for the first time */
  created: string[];
  /** Feature IDs whose Issue content changed in the tracker and was refreshed */
  updated: string[];
  /** Feature IDs that already matched their Issue */
  unchanged: string[];
  /** Feature IDs newly flagged because their Issue is no longer in the active sprint */
  leftSprint: string[];
  /** Feature IDs whose flag was cleared because their Issue is back in the active sprint */
  returnedToSprint: string[];
}

/**
 * Feature ID for a Feature imported from an Issue.
 * Deterministic so importing the same Issue twice can never create two Features.
 */
export function getIssueFeatureId(source: IssueSourceId, issueId: string): string {
  const safeId = issueId.replace(/[^A-Za-z0-9_-]/g, '_');
  return `issue-${source}-${safeId}`;
}

/** The Issue link on a Feature, or null when the Feature is not linked to an Issue */
export function getFeatureIssueLink(feature: {
  issueSource?: unknown;
  issueId?: unknown;
  issueKey?: unknown;
  issueUrl?: unknown;
  issueType?: unknown;
}): FeatureIssueLink | null {
  const { issueSource, issueId, issueKey, issueUrl, issueType } = feature;
  if (
    typeof issueSource !== 'string' ||
    !ISSUE_SOURCE_IDS.includes(issueSource as IssueSourceId) ||
    typeof issueId !== 'string' ||
    typeof issueKey !== 'string'
  ) {
    return null;
  }
  return {
    issueSource: issueSource as IssueSourceId,
    issueId,
    issueKey,
    issueUrl: typeof issueUrl === 'string' ? issueUrl : '',
    ...(typeof issueType === 'string' ? { issueType } : {}),
  };
}

/** What the Branch Pattern needs to know about a Feature's Issue */
export interface FeatureBranchIssueRef {
  issueKey?: string;
  issueType?: string;
}

/**
 * The Issue a Feature's branch name is built from. The Feature's Issue link
 * (`issueKey`, `issueType`) comes first; a Feature created from a GitHub issue
 * before links existed carries the issue number in its id (`issue-<number>-...`).
 * A Feature with no Issue has no key.
 */
export function getFeatureBranchIssueRef(
  feature: Record<string, unknown> | null | undefined
): FeatureBranchIssueRef {
  if (!feature) return {};
  const link = getFeatureIssueLink(feature);
  if (link && link.issueKey.trim()) {
    return { issueKey: link.issueKey, ...(link.issueType ? { issueType: link.issueType } : {}) };
  }
  const match = typeof feature.id === 'string' ? feature.id.match(/^issue-(\d+)-/) : null;
  return match ? { issueKey: match[1] } : {};
}
