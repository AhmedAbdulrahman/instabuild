/**
 * Generates pull request titles and descriptions with AI.
 *
 * Used by the "Generate with AI" button and by PR creation. When the
 * repository has a PR template the agent fills it in, using the Feature's
 * verification notes and Acceptance Criteria for testing instructions and
 * referencing the Issue the Feature is linked to.
 */

import { execFile } from 'child_process';
import { promisify } from 'util';
import type { Feature } from '@instabuild/types';
import { createLogger } from '@instabuild/utils';
import { isCursorModel, stripProviderPrefix } from '@instabuild/types';
import { resolvePhaseModel } from '@instabuild/model-resolver';
import { ProviderFactory } from '../providers/provider-factory.js';
import type { SettingsService } from './settings-service.js';
import type { FeatureLoader } from './feature-loader.js';
import { getPhaseModelWithOverrides } from '../lib/settings-helpers.js';
import { findPRTemplates, selectPRTemplate, type PRTemplate } from '../lib/pr-template.js';
import {
  resolveIssueReference,
  formatIssueReferences,
  ensureIssueReferences,
  extractTestingNotes,
  extractAcceptanceCriteria,
  stripTemplateComments,
  type IssueReference,
  type TestingNotes,
} from '../lib/pr-description-context.js';

const logger = createLogger('PRDescription');
const execFileAsync = promisify(execFile);

/** Timeout for AI provider calls in milliseconds */
const AI_TIMEOUT_MS = 30_000;
/** Filling a template is a longer answer */
const AI_TEMPLATE_TIMEOUT_MS = 60_000;

/** Max diff size to send to AI (characters) */
const MAX_DIFF_SIZE = 15_000;
/** Max Feature description size to send to AI (characters) */
const MAX_FEATURE_DESCRIPTION_SIZE = 4_000;

const COMMON_RULES = `- Your ENTIRE response must start with ---TITLE--- and contain nothing before it
- The title should be concise and descriptive (50-72 characters)
- Use imperative mood for the title (e.g., "Add dark mode toggle" not "Added dark mode toggle")
- The description should explain WHAT changed and WHY
- Group related changes together
- Use markdown formatting for the body
- Do NOT include the branch name in the title
- Focus on the user-facing impact when possible
- If there are breaking changes, mention them prominently
- The diff may include both committed changes and uncommitted working directory changes. Treat all changes as part of the PR since uncommitted changes will be committed when the PR is created
- Do NOT distinguish between committed and uncommitted changes in the output - describe all changes as a unified set of PR changes
- EXCLUDE any files that are gitignored (e.g., node_modules, dist, build, .env files, lock files, generated files, binary artifacts, coverage reports, cache directories). These should not be mentioned in the description even if they appear in the diff
- Focus only on meaningful source code changes that are tracked by git and relevant to reviewers`;

const PREAMBLE = `You are a pull request description generator. Your task is to create a clear, well-structured PR title and description based on the git diff and branch information provided.

IMPORTANT: Do NOT include any conversational text, explanations, or preamble. Do NOT say things like "I'll analyze..." or "Here is...". Output ONLY the structured format below and nothing else.`;

export const PR_DESCRIPTION_SYSTEM_PROMPT = `${PREAMBLE}

Output your response in EXACTLY this format (including the markers):
---TITLE---
<a concise PR title, 50-72 chars, imperative mood>
---BODY---
## Summary
<1-3 bullet points describing the key changes>

## Changes
<Detailed list of what was changed and why>

Rules:
${COMMON_RULES}`;

export const PR_TEMPLATE_SYSTEM_PROMPT = `${PREAMBLE}

The repository has a PR template, given in the user message. The body MUST be that template, filled in.

Output your response in EXACTLY this format (including the markers):
---TITLE---
<a concise PR title, 50-72 chars, imperative mood>
---BODY---
<the PR template, filled in>

Template rules:
- Keep every heading of the template, with the same text, level and order. Do not add, rename or drop headings
- Fill every section with real content about this change. If a section truly does not apply, write "N/A" and a short reason
- Keep every checkbox line of the template. Tick it ("- [x]") only if it is true for this change; otherwise leave it unticked ("- [ ]")
- Remove all HTML comments (<!-- ... -->) and any placeholder or instruction text from the template; replace them with the real content
- For any testing, QA or "how to test" section, use the testing notes and Acceptance Criteria given in the user message: say how the change was verified and give the steps a reviewer can follow
- If Issue references are given, include each one verbatim on its own line, in the section meant for related issues if the template has one, otherwise at the end

Rules:
${COMMON_RULES}`;

/** The branch's changes, as given to the agent */
export interface BranchChanges {
  branchName: string;
  baseBranch: string;
  commitLog: string;
  diff: string;
}

/** Everything besides the diff that goes into a PR description */
export interface PRDescriptionContext {
  template?: PRTemplate | null;
  feature?: { title?: string; description?: string } | null;
  acceptanceCriteria?: string | null;
  testing?: TestingNotes | null;
  issueReference?: IssueReference;
}

const truncate = (text: string, max: number, note: string) =>
  text.length > max ? `${text.substring(0, max)}\n\n[... ${note} truncated ...]` : text;

/** The system and user prompts for a PR description */
export function buildPRDescriptionPrompts(
  changes: BranchChanges,
  context: PRDescriptionContext
): { systemPrompt: string; userPrompt: string } {
  const { template, feature, acceptanceCriteria, testing, issueReference } = context;

  let userPrompt = `Generate a pull request title and description for the following changes.\n\nBranch: ${changes.branchName}\nBase Branch: ${changes.baseBranch}\n`;

  if (feature && (feature.title || feature.description)) {
    userPrompt += `\nFeature: ${feature.title || '(untitled)'}\n`;
    if (feature.description) {
      userPrompt += `${truncate(feature.description, MAX_FEATURE_DESCRIPTION_SIZE, 'description')}\n`;
    }
  }

  if (acceptanceCriteria) {
    userPrompt += `\nAcceptance Criteria:\n${acceptanceCriteria}\n`;
  }

  if (testing && (testing.result !== 'missing' || testing.notes)) {
    userPrompt += `\nTesting notes from the implementing agent's Run (use these for testing instructions):\nAutomated verification: ${testing.result === 'missing' ? 'not reported' : testing.result}\n`;
    if (testing.notes) userPrompt += `${testing.notes}\n`;
  }

  const references = formatIssueReferences(issueReference ?? {});
  if (references.length > 0) {
    userPrompt += `\nIssue references (include each verbatim on its own line in the body):\n${references.join('\n')}\n`;
  }

  if (template) {
    userPrompt += `\nPR template (${template.id}) to fill in:\n<template>\n${template.content.trim()}\n</template>\n`;
  }

  if (changes.commitLog) {
    userPrompt += `\nCommit History:\n${changes.commitLog}\n`;
  }

  if (changes.diff) {
    userPrompt += `\n\`\`\`diff\n${truncate(changes.diff, MAX_DIFF_SIZE, 'diff')}\n\`\`\``;
  }

  return {
    systemPrompt: template ? PR_TEMPLATE_SYSTEM_PROMPT : PR_DESCRIPTION_SYSTEM_PROMPT,
    userPrompt,
  };
}

/** Reads the title and body out of the agent's answer */
export function parsePRDescriptionResponse(fullResponse: string): { title: string; body: string } {
  let title = '';
  let body = '';

  // The model may include conversational preamble before the structured markers,
  // so we search for the markers anywhere in the response, not just at the start.
  const titleMatch = fullResponse.match(/---TITLE---\s*\n([\s\S]*?)(?=---BODY---|$)/);
  const bodyMatch = fullResponse.match(/---BODY---\s*\n([\s\S]*?)$/);

  if (titleMatch && bodyMatch) {
    title = titleMatch[1].trim();
    body = bodyMatch[1].trim();
  } else {
    // Fallback: skip conversational preamble lines ("I'll", "Here is", ...)
    const lines = fullResponse.split('\n').filter((line) => line.trim().length > 0);

    let startIndex = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (
        /^(I'll|I will|Here('s| is| are)|Let me|Based on|Looking at|Analyzing|Sure|OK|Okay|Of course)/i.test(
          line
        ) ||
        /^(The following|Below is|This (is|will)|After (analyzing|reviewing|looking))/i.test(line)
      ) {
        startIndex = i + 1;
        continue;
      }
      break;
    }

    const contentLines = lines.slice(startIndex);
    if (contentLines.length > 0) {
      title = contentLines[0].trim();
      body = contentLines.slice(1).join('\n').trim();
    } else {
      title = lines[0]?.trim() || '';
      body = lines.slice(1).join('\n').trim();
    }
  }

  // Clean up title - remove any markdown headings, quotes, or marker artifacts
  title = title
    .replace(/^#+\s*/, '')
    .replace(/^["']|["']$/g, '')
    .replace(/^---\w+---\s*/, '');

  return { title, body };
}

/**
 * Guarantees what the prompt asks for: no template comments left behind, and
 * the Issue references present.
 */
export function finalizePRBody(body: string, context: PRDescriptionContext): string {
  const cleaned = context.template ? stripTemplateComments(body) : body;
  return ensureIssueReferences(cleaned, context.issueReference ?? {});
}

/** The Feature whose Worktree is on this branch, most recently created first */
async function findFeatureForBranch(
  featureLoader: FeatureLoader,
  projectPath: string,
  branchName: string
): Promise<Feature | null> {
  const features = await featureLoader.getAll(projectPath);
  const matches = features.filter((f) => f.branchName === branchName);
  matches.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  return matches[0] ?? null;
}

export interface LoadPRDescriptionContextOptions {
  worktreePath: string;
  branchName: string;
  /** Needed to find the Feature; without it the description uses the diff only */
  projectPath?: string;
  /** The template the user picked; undefined = default, '' = none */
  templateId?: string;
  featureLoader?: FeatureLoader;
}

export async function loadPRDescriptionContext(
  options: LoadPRDescriptionContextOptions
): Promise<PRDescriptionContext> {
  const { worktreePath, branchName, projectPath, templateId, featureLoader } = options;

  const template = selectPRTemplate(await findPRTemplates(worktreePath), templateId);

  let feature: Feature | null = null;
  let agentOutput: string | null = null;
  if (featureLoader && projectPath) {
    try {
      feature = await findFeatureForBranch(featureLoader, projectPath, branchName);
      if (feature) agentOutput = await featureLoader.getAgentOutput(projectPath, feature.id);
    } catch (error) {
      logger.warn('Could not load the Feature for the PR description', error);
    }
  }

  return {
    template,
    feature: feature ? { title: feature.title, description: feature.description } : null,
    acceptanceCriteria: extractAcceptanceCriteria(feature),
    testing: feature ? extractTestingNotes(agentOutput) : null,
    issueReference: resolveIssueReference(feature),
  };
}

/** Parse a unified diff into per-file hunks keyed by file path */
function parseDiffIntoFileHunks(diffText: string): Map<string, string> {
  const fileHunks = new Map<string, string>();
  if (!diffText.trim()) return fileHunks;

  // Split on "diff --git" boundaries (keep the delimiter)
  const sections = diffText.split(/(?=^diff --git )/m);
  for (const section of sections) {
    if (!section.trim()) continue;
    // Use a back-reference pattern so the "b/" side must match the "a/" capture,
    // correctly handling paths that contain " b/" in their name.
    // Falls back to a two-capture pattern to handle renames (a/ and b/ differ).
    const backrefMatch = section.match(/^diff --git a\/(.+) b\/\1$/m);
    const renameMatch = !backrefMatch ? section.match(/^diff --git a\/(.+) b\/(.+)$/m) : null;
    const match = backrefMatch || renameMatch;
    if (match) {
      const filePath = backrefMatch ? match[1] : match[2];
      const existing = fileHunks.get(filePath) ?? '';
      fileHunks.set(filePath, existing + section);
    }
  }
  return fileHunks;
}

async function gitOutput(args: string[], cwd: string, maxBuffer = 1024 * 1024 * 5) {
  const { stdout } = await execFileAsync('git', args, { cwd, maxBuffer });
  return stdout;
}

/**
 * The branch's changes against the base: committed, staged and unstaged diffs
 * of tracked files (deduplicated per file), and the commits on the branch.
 * Untracked files are left out: they are usually artifacts unrelated to the PR.
 */
export async function collectBranchChanges(
  worktreePath: string,
  baseBranch?: string
): Promise<BranchChanges> {
  const branchName = (await gitOutput(['rev-parse', '--abbrev-ref', 'HEAD'], worktreePath)).trim();
  const base = baseBranch || 'main';

  let committedDiff = '';
  try {
    committedDiff = await gitOutput(['diff', `${base}...HEAD`], worktreePath);
  } catch {
    // Base branch may not exist locally; try the remote tracking branch
    try {
      committedDiff = await gitOutput(['diff', `origin/${base}...HEAD`], worktreePath);
    } catch {
      logger.warn(`Could not get committed diff against ${base} or origin/${base}`);
    }
  }

  let stagedDiff = '';
  try {
    stagedDiff = await gitOutput(['diff', '--cached'], worktreePath);
  } catch (err) {
    logger.debug('Failed to get staged diff', err);
  }

  let unstagedDiff = '';
  try {
    unstagedDiff = await gitOutput(['diff'], worktreePath);
  } catch (err) {
    logger.debug('Failed to get unstaged diff', err);
  }

  // Concatenate hunks per file in order (committed → staged → unstaged) so a
  // file changed in several sources is neither lost nor double-counted.
  const combinedFileHunks = new Map<string, string>();
  for (const source of [committedDiff, stagedDiff, unstagedDiff]) {
    for (const [filePath, hunk] of parseDiffIntoFileHunks(source)) {
      combinedFileHunks.set(filePath, (combinedFileHunks.get(filePath) ?? '') + hunk);
    }
  }
  const diff = Array.from(combinedFileHunks.values()).join('');

  if (combinedFileHunks.size > 0) {
    logger.info(`PR description scope: ${combinedFileHunks.size} file(s)`);
    logger.debug(`PR description scope files: ${Array.from(combinedFileHunks.keys()).join(', ')}`);
  }

  // The commit log is always scoped to the base so it only has this PR's commits;
  // an unscoped log would include base-branch commits and mislead the agent.
  let commitLog = '';
  try {
    commitLog = (
      await gitOutput(
        ['log', `${base}..HEAD`, '--oneline', '--no-decorate'],
        worktreePath,
        1024 * 1024
      )
    ).trim();
  } catch {
    try {
      commitLog = (
        await gitOutput(
          ['log', `origin/${base}..HEAD`, '--oneline', '--no-decorate'],
          worktreePath,
          1024 * 1024
        )
      ).trim();
    } catch {
      logger.warn(`Could not get commit log against ${base} or origin/${base}`);
    }
  }

  return { branchName, baseBranch: base, commitLog, diff };
}

/** Wraps an async generator with a timeout */
async function* withTimeout<T>(
  generator: AsyncIterable<T>,
  timeoutMs: number
): AsyncGenerator<T, void, unknown> {
  let timerId: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timerId = setTimeout(
      () => reject(new Error(`AI provider timed out after ${timeoutMs}ms`)),
      timeoutMs
    );
  });

  const iterator = generator[Symbol.asyncIterator]();
  let done = false;

  try {
    while (!done) {
      const result = await Promise.race([iterator.next(), timeoutPromise]).catch(async (err) => {
        // Timeout (or other error) — attempt to gracefully close the source generator
        await iterator.return?.();
        throw err;
      });
      if (result.done) {
        done = true;
      } else {
        yield result.value;
      }
    }
  } finally {
    clearTimeout(timerId);
  }
}

export class NoChangesError extends Error {
  constructor() {
    super('No changes found to generate a PR description from');
    this.name = 'NoChangesError';
  }
}

export interface GeneratePRDescriptionOptions {
  worktreePath: string;
  baseBranch?: string;
  context: PRDescriptionContext;
  settingsService?: SettingsService;
  /** Precomputed changes; collected from the worktree when omitted */
  changes?: BranchChanges;
}

/** Asks the configured model for a PR title and body */
export async function generatePRDescription(
  options: GeneratePRDescriptionOptions
): Promise<{ title: string; body: string }> {
  const { worktreePath, baseBranch, context, settingsService } = options;
  const changes = options.changes ?? (await collectBranchChanges(worktreePath, baseBranch));

  if (!changes.diff.trim() && !changes.commitLog.trim()) {
    throw new NoChangesError();
  }

  const { systemPrompt, userPrompt } = buildPRDescriptionPrompts(changes, context);

  const {
    phaseModel: phaseModelEntry,
    provider: claudeCompatibleProvider,
    credentials,
  } = await getPhaseModelWithOverrides(
    'commitMessageModel',
    settingsService,
    worktreePath,
    '[GeneratePRDescription]'
  );
  const { model, thinkingLevel } = resolvePhaseModel(phaseModelEntry);

  logger.info(
    `Using model for PR description: ${model}`,
    claudeCompatibleProvider ? `via provider: ${claudeCompatibleProvider.name}` : 'direct API',
    context.template ? `with template ${context.template.id}` : 'without template'
  );

  const aiProvider = ProviderFactory.getProviderForModel(model);
  const bareModel = stripProviderPrefix(model);

  // For Cursor models, combine prompts
  const cursor = isCursorModel(model);
  const stream = aiProvider.executeQuery({
    prompt: cursor ? `${systemPrompt}\n\n${userPrompt}` : userPrompt,
    model: bareModel,
    cwd: worktreePath,
    systemPrompt: cursor ? undefined : systemPrompt,
    maxTurns: 1,
    allowedTools: [],
    readOnly: true,
    thinkingLevel,
    claudeCompatibleProvider,
    credentials,
  });

  let responseText = '';
  const timeoutMs = context.template ? AI_TEMPLATE_TIMEOUT_MS : AI_TIMEOUT_MS;
  for await (const msg of withTimeout(stream, timeoutMs)) {
    if (msg.type === 'assistant' && msg.message?.content) {
      for (const block of msg.message.content) {
        if (block.type === 'text' && block.text) {
          responseText += block.text;
        }
      }
    } else if (msg.type === 'result' && msg.subtype === 'success' && msg.result) {
      // Use result text if longer than accumulated text (consistent with simpleQuery pattern)
      if (msg.result.length > responseText.length) {
        responseText = msg.result;
      }
    }
  }

  const fullResponse = responseText.trim();
  if (!fullResponse) {
    throw new Error('Failed to generate PR description - empty response');
  }

  const { title, body } = parsePRDescriptionResponse(fullResponse);
  logger.info(`Generated PR title: ${title.substring(0, 100)}...`);
  return { title, body: finalizePRBody(body, context) };
}
