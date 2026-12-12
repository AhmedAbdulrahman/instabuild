/**
 * GitHub Issues as an Issue source, read through the `gh` CLI.
 *
 * This is the GitHub Issues view's original listing logic, moved behind the
 * shared IssueSource interface unchanged: open Issues (up to 100, with linked
 * pull requests) followed by closed Issues (up to 50).
 */

import { exec, spawn } from 'child_process';
import { promisify } from 'util';
import type {
  Issue,
  IssueSource,
  IssueSourceConnection,
  IssueSourceContext,
} from '@instabuild/types';
import { createLogger } from '@instabuild/utils';
import { execEnv } from '../../../lib/exec-utils.js';
import {
  checkGitHubRemote,
  type GitHubRemoteStatus,
} from '../../../routes/github/routes/check-github-remote.js';
import { IssueSourceError } from '../issue-source-error.js';

const logger = createLogger('GitHubIssueSource');
const execAsync = promisify(exec);

const OPEN_ISSUES_LIMIT = 100;
const CLOSED_ISSUES_LIMIT = 50;
const ISSUE_LIST_FIELDS = 'number,title,state,author,createdAt,labels,url,body,assignees';
const ISSUE_STATE_OPEN = 'open';
const ISSUE_STATE_CLOSED = 'closed';
const GH_ISSUE_LIST_COMMAND = 'gh issue list';
const GH_STATE_FLAG = '--state';
const GH_JSON_FLAG = '--json';
const GH_LIMIT_FLAG = '--limit';
const LINKED_PRS_BATCH_SIZE = 20;
const LINKED_PRS_TIMELINE_ITEMS = 10;
const NO_REMOTE_MESSAGE = 'Project does not have a GitHub remote';

export interface GitHubLabel {
  name: string;
  color: string;
}

export interface GitHubAuthor {
  login: string;
  avatarUrl?: string;
}

export interface GitHubAssignee {
  login: string;
  avatarUrl?: string;
}

export interface LinkedPullRequest {
  number: number;
  title: string;
  state: string;
  url: string;
}

/** An Issue exactly as `gh issue list --json` returns it, plus linked PRs */
export interface GitHubIssue {
  number: number;
  title: string;
  state: string;
  author: GitHubAuthor;
  createdAt: string;
  labels: GitHubLabel[];
  url: string;
  body: string;
  assignees: GitHubAssignee[];
  linkedPRs?: LinkedPullRequest[];
}

/** External effects, injectable for tests */
export interface GitHubIssueSourceDeps {
  checkRemote(projectPath: string): Promise<GitHubRemoteStatus>;
  /** Run a gh command line in the project and return stdout */
  runGh(command: string, projectPath: string): Promise<string>;
  /** Run a GraphQL query with `gh api graphql` and return the parsed response */
  graphql(projectPath: string, query: string): Promise<Record<string, unknown>>;
}

const defaultDeps: GitHubIssueSourceDeps = {
  checkRemote: checkGitHubRemote,
  async runGh(command, projectPath) {
    const { stdout } = await execAsync(command, { cwd: projectPath, env: execEnv });
    return stdout;
  },
  graphql(projectPath, query) {
    // Use spawn with stdin to avoid shell injection vulnerabilities
    // --input - reads the JSON request body from stdin
    const requestBody = JSON.stringify({ query });
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const gh = spawn('gh', ['api', 'graphql', '--input', '-'], {
        cwd: projectPath,
        env: execEnv,
      });

      let stdout = '';
      let stderr = '';
      gh.stdout.on('data', (data: Buffer) => (stdout += data.toString()));
      gh.stderr.on('data', (data: Buffer) => (stderr += data.toString()));

      gh.on('close', (code) => {
        if (code !== 0) {
          return reject(new Error(`gh process exited with code ${code}: ${stderr}`));
        }
        try {
          resolve(JSON.parse(stdout));
        } catch (e) {
          reject(e);
        }
      });

      gh.stdin.write(requestBody);
      gh.stdin.end();
    });
  },
};

function buildLinkedPRsQuery(owner: string, repo: string, batch: number[]): string {
  const issueQueries = batch
    .map(
      (num, idx) => `
        issue${idx}: issueOrPullRequest(number: ${num}) {
          ... on Issue {
            number
            timelineItems(
              first: ${LINKED_PRS_TIMELINE_ITEMS}
              itemTypes: [CROSS_REFERENCED_EVENT, CONNECTED_EVENT]
            ) {
              nodes {
                ... on CrossReferencedEvent {
                  source {
                    ... on PullRequest {
                      number
                      title
                      state
                      url
                    }
                  }
                }
                ... on ConnectedEvent {
                  subject {
                    ... on PullRequest {
                      number
                      title
                      state
                      url
                    }
                  }
                }
              }
            }
          }
          ... on PullRequest {
            number
            timelineItems(
              first: ${LINKED_PRS_TIMELINE_ITEMS}
              itemTypes: [CROSS_REFERENCED_EVENT, CONNECTED_EVENT]
            ) {
              nodes {
                ... on CrossReferencedEvent {
                  source {
                    ... on PullRequest {
                      number
                      title
                      state
                      url
                    }
                  }
                }
                ... on ConnectedEvent {
                  subject {
                    ... on PullRequest {
                      number
                      title
                      state
                      url
                    }
                  }
                }
              }
            }
          }
        }`
    )
    .join('\n');

  return `{
      repository(owner: "${owner}", name: "${repo}") {
        ${issueQueries}
      }
    }`;
}

function toIssue(raw: GitHubIssue, state: 'open' | 'closed'): Issue<GitHubIssue> {
  return {
    source: 'github',
    id: String(raw.number),
    key: String(raw.number),
    url: raw.url,
    title: raw.title,
    state,
    status: raw.state,
    description: raw.body || '',
    labels: (raw.labels ?? []).map((label) => label.name),
    createdAt: raw.createdAt,
    raw,
  };
}

export class GitHubIssueSource implements IssueSource<GitHubIssue> {
  readonly id = 'github' as const;
  readonly displayName = 'GitHub';

  constructor(private readonly deps: GitHubIssueSourceDeps = defaultDeps) {}

  async isConfigured(ctx: IssueSourceContext): Promise<boolean> {
    const remote = await this.deps.checkRemote(ctx.projectPath);
    return remote.hasGitHubRemote;
  }

  async checkConnection(ctx: IssueSourceContext): Promise<IssueSourceConnection> {
    const remote = await this.deps.checkRemote(ctx.projectPath);
    if (!remote.hasGitHubRemote) {
      return { ok: false, code: 'not_configured', message: NO_REMOTE_MESSAGE };
    }
    return { ok: true, account: remote.owner ?? undefined };
  }

  async listIssues(ctx: IssueSourceContext): Promise<Issue<GitHubIssue>[]> {
    const { projectPath } = ctx;

    // First check if this is a GitHub repo
    const remoteStatus = await this.deps.checkRemote(projectPath);
    if (!remoteStatus.hasGitHubRemote) {
      throw new IssueSourceError('not_configured', NO_REMOTE_MESSAGE);
    }

    // Fetch open and closed issues in parallel (now including assignees)
    const repoQualifier =
      remoteStatus.owner && remoteStatus.repo ? `${remoteStatus.owner}/${remoteStatus.repo}` : '';
    const repoFlag = repoQualifier ? `-R ${repoQualifier}` : '';
    const listCommand = (state: string, limit: number) =>
      [
        GH_ISSUE_LIST_COMMAND,
        repoFlag,
        `${GH_STATE_FLAG} ${state}`,
        `${GH_JSON_FLAG} ${ISSUE_LIST_FIELDS}`,
        `${GH_LIMIT_FLAG} ${limit}`,
      ]
        .filter(Boolean)
        .join(' ');

    const [openStdout, closedStdout] = await Promise.all([
      this.deps.runGh(listCommand(ISSUE_STATE_OPEN, OPEN_ISSUES_LIMIT), projectPath),
      this.deps.runGh(listCommand(ISSUE_STATE_CLOSED, CLOSED_ISSUES_LIMIT), projectPath),
    ]);

    const openIssues: GitHubIssue[] = JSON.parse(openStdout || '[]');
    const closedIssues: GitHubIssue[] = JSON.parse(closedStdout || '[]');

    // Fetch linked PRs for open issues (more relevant for active work)
    if (remoteStatus.owner && remoteStatus.repo && openIssues.length > 0) {
      const linkedPRsMap = await this.fetchLinkedPRs(
        projectPath,
        remoteStatus.owner,
        remoteStatus.repo,
        openIssues.map((i) => i.number)
      );

      // Attach linked PRs to issues
      for (const issue of openIssues) {
        const linkedPRs = linkedPRsMap.get(issue.number);
        if (linkedPRs) {
          issue.linkedPRs = linkedPRs;
        }
      }
    }

    return [
      ...openIssues.map((issue) => toIssue(issue, 'open')),
      ...closedIssues.map((issue) => toIssue(issue, 'closed')),
    ];
  }

  /**
   * Fetch linked PRs for a list of issues using GitHub GraphQL API
   */
  private async fetchLinkedPRs(
    projectPath: string,
    owner: string,
    repo: string,
    issueNumbers: number[]
  ): Promise<Map<number, LinkedPullRequest[]>> {
    const linkedPRsMap = new Map<number, LinkedPullRequest[]>();

    // We fetch up to 20 issues at a time to avoid query limits
    for (let i = 0; i < issueNumbers.length; i += LINKED_PRS_BATCH_SIZE) {
      const batch = issueNumbers.slice(i, i + LINKED_PRS_BATCH_SIZE);
      const query = buildLinkedPRsQuery(owner, repo, batch);

      try {
        const response = await this.deps.graphql(projectPath, query);

        const repoData = (response?.data as Record<string, unknown>)?.repository as Record<
          string,
          unknown
        > | null;

        if (repoData) {
          batch.forEach((issueNum, idx) => {
            const issueData = repoData[`issue${idx}`] as {
              timelineItems?: {
                nodes?: Array<{
                  source?: { number?: number; title?: string; state?: string; url?: string };
                  subject?: { number?: number; title?: string; state?: string; url?: string };
                }>;
              };
            } | null;
            if (issueData?.timelineItems?.nodes) {
              const linkedPRs: LinkedPullRequest[] = [];
              const seenPRs = new Set<number>();

              for (const node of issueData.timelineItems.nodes) {
                const pr = node?.source || node?.subject;
                if (pr?.number && !seenPRs.has(pr.number)) {
                  seenPRs.add(pr.number);
                  linkedPRs.push({
                    number: pr.number,
                    title: pr.title || '',
                    state: (pr.state || '').toLowerCase(),
                    url: pr.url || '',
                  });
                }
              }

              if (linkedPRs.length > 0) {
                linkedPRsMap.set(issueNum, linkedPRs);
              }
            }
          });
        }
      } catch (error) {
        // If GraphQL fails, continue without linked PRs
        logger.warn(
          'Failed to fetch linked PRs via GraphQL:',
          error instanceof Error ? error.message : error
        );
      }
    }

    return linkedPRsMap;
  }
}
