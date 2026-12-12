/**
 * Instruction Files for Runs: which files each provider loads natively, and the
 * Run's system prompt with the rest injected.
 *
 * What each provider loads natively (checked against the SDK/CLI sources):
 * - Claude (Agent SDK): CLAUDE.md, only when `autoLoadClaudeMd` adds settingSources.
 * - Codex (codex-sdk vendored binary, core/src/project_doc.rs): AGENTS.md from the
 *   repository root down to the cwd; its system prompt has the agent read nested
 *   AGENTS.md files for the folders it works in.
 * - Cursor (cursor-agent LocalCursorRulesService): .cursor/rules, AGENTS.md and
 *   CLAUDE.md, root and nested.
 * - Copilot (@github/copilot CLI behind @github/copilot-sdk): .github/copilot-instructions.md,
 *   .github/instructions/**\/*.instructions.md, and AGENTS.md and CLAUDE.md at the cwd.
 * - OpenCode (SystemPrompt.custom): the first of AGENTS.md, CLAUDE.md, CONTEXT.md
 *   found from the cwd up to the worktree root.
 * - Gemini CLI: GEMINI.md only (gemini-cli-core DEFAULT_CONTEXT_FILENAME).
 */

import type { ModelProvider } from '@instabuild/types';
import type {
  InstructionFileInfo,
  LoadContextFilesOptions,
  ContextFilesResult,
  TaskContext,
} from '@instabuild/utils';
import { createLogger } from '@instabuild/utils';
import type { SettingsService } from '../services/settings-service.js';
import { NO_AI_ATTRIBUTION_INSTRUCTION } from './ai-attribution.js';

const logger = createLogger('InstructionFiles');

export interface NativeLoadingContext {
  /** Whether the Claude Agent SDK loads CLAUDE.md through settingSources */
  autoLoadClaudeMd: boolean;
}

const isRootAgentsMd = (file: InstructionFileInfo) =>
  file.kind === 'agents-md' && file.scope === '';

/**
 * Whether a provider loads this Instruction File itself, so Instabuild must not
 * inject it again.
 */
export function providerLoadsInstructionFile(
  provider: ModelProvider | string,
  file: InstructionFileInfo,
  allFiles: InstructionFileInfo[],
  context: NativeLoadingContext
): boolean {
  switch (provider) {
    case 'claude':
      return file.kind === 'claude-md' && context.autoLoadClaudeMd;
    case 'codex':
      return file.kind === 'agents-md';
    case 'cursor':
      return file.kind === 'cursor-rule' || file.kind === 'agents-md' || file.kind === 'claude-md';
    case 'copilot':
      return (
        file.kind === 'copilot-instructions' ||
        file.kind === 'copilot-path-instructions' ||
        file.kind === 'claude-md' ||
        isRootAgentsMd(file)
      );
    case 'opencode':
      if (isRootAgentsMd(file)) return true;
      return file.kind === 'claude-md' && !allFiles.some(isRootAgentsMd);
    default:
      return false;
  }
}

/**
 * Whether the Project gives its Runs the repository's Instruction Files.
 * On by default; a Project can turn it off.
 */
export async function getLoadInstructionFilesSetting(
  projectPath: string,
  settingsService?: SettingsService | null
): Promise<boolean> {
  if (!settingsService) return true;
  try {
    const projectSettings = await settingsService.getProjectSettings(projectPath);
    return projectSettings.loadInstructionFiles ?? true;
  } catch (error) {
    logger.warn(`Failed to read loadInstructionFiles for ${projectPath}, using default`, error);
    return true;
  }
}

export interface RunContextOptions {
  projectPath: string;
  /** Repository checkout the Run works in (the worktree, or the Project itself) */
  workDir: string;
  provider: ModelProvider | string;
  autoLoadClaudeMd: boolean;
  settingsService?: SettingsService | null;
  taskContext?: TaskContext;
  fsModule?: LoadContextFilesOptions['fsModule'];
  loadContextFiles: (options: LoadContextFilesOptions) => Promise<ContextFilesResult>;
}

/**
 * Loads a Run's context. Its `formattedPrompt` is the Run's system prompt: the
 * precedence, the Instruction Files the provider does not load itself, then
 * Context Files and Memory.
 */
export async function loadRunContext(options: RunContextOptions): Promise<ContextFilesResult> {
  const enabled = await getLoadInstructionFilesSetting(
    options.projectPath,
    options.settingsService
  );
  const nativeContext: NativeLoadingContext = { autoLoadClaudeMd: options.autoLoadClaudeMd };

  const result = await options.loadContextFiles({
    projectPath: options.projectPath,
    fsModule: options.fsModule,
    taskContext: options.taskContext,
    instructionFiles: {
      rootDir: options.workDir,
      enabled,
      isNativelyLoaded: (file, allFiles) =>
        providerLoadsInstructionFile(options.provider, file, allFiles, nativeContext),
    },
  });

  // Providers with no setting to turn off commit attribution are told not to write it (ADR 0004)
  result.formattedPrompt = [result.formattedPrompt, NO_AI_ATTRIBUTION_INSTRUCTION]
    .filter(Boolean)
    .join('\n\n');

  const injected = result.instructionFiles?.map((f) => f.relativePath) ?? [];
  const native = result.nativeInstructionFiles?.map((f) => f.relativePath) ?? [];
  if (injected.length > 0 || native.length > 0) {
    logger.info(
      `Instruction Files for ${options.provider} Run: injected [${injected.join(', ')}], ` +
        `loaded by provider [${native.join(', ')}]${enabled ? '' : ' (injection off for this Project)'}`
    );
  }

  return result;
}
