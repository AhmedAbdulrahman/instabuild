import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import {
  discoverInstructionFiles,
  parseInstructionFrontmatter,
  INSTRUCTION_PRECEDENCE_PROMPT,
} from '../src/instruction-files';
import { loadContextFiles, type ContextFsModule } from '../src/context-loader';

const fsModule = fs as unknown as ContextFsModule;

async function write(root: string, relativePath: string, content: string) {
  const filePath = path.join(root, relativePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content);
}

describe('instruction-files', () => {
  let repo: string;

  beforeEach(async () => {
    repo = await fs.mkdtemp(path.join(os.tmpdir(), 'instruction-files-test-'));
  });

  afterEach(async () => {
    await fs.rm(repo, { recursive: true, force: true });
  });

  describe('parseInstructionFrontmatter', () => {
    it('reads strings, booleans, inline and block lists', () => {
      const { data, body } = parseInstructionFrontmatter(
        '---\napplyTo: "src/**/*.ts, test/**"\nalwaysApply: false\nglobs: [a.ts, "b.ts"]\nexcludeAgent:\n  - coding-agent\n---\nBody'
      );
      expect(data).toEqual({
        applyTo: 'src/**/*.ts, test/**',
        alwaysApply: false,
        globs: ['a.ts', 'b.ts'],
        excludeAgent: ['coding-agent'],
      });
      expect(body).toBe('Body');
    });

    it('returns the whole text when there is no frontmatter', () => {
      expect(parseInstructionFrontmatter('Just text')).toEqual({ data: {}, body: 'Just text' });
    });
  });

  describe('discoverInstructionFiles', () => {
    it('finds every kind of Instruction File with its scope', async () => {
      await write(repo, 'CLAUDE.md', 'claude rules');
      await write(repo, 'AGENTS.md', 'root agents rules');
      await write(repo, 'packages/api/AGENTS.md', 'api agents rules');
      await write(repo, 'node_modules/dep/AGENTS.md', 'dependency rules');
      await write(repo, '.hidden/AGENTS.md', 'hidden rules');
      await write(repo, '.github/copilot-instructions.md', 'copilot rules');
      await write(
        repo,
        '.github/instructions/ts.instructions.md',
        '---\napplyTo: "**/*.ts,**/*.tsx"\n---\nts rules'
      );
      await write(
        repo,
        '.github/instructions/all.instructions.md',
        '---\napplyTo: "**"\n---\neverywhere rules'
      );
      await write(repo, '.github/instructions/none.instructions.md', 'no applyTo, never applied');
      await write(
        repo,
        '.github/instructions/review.instructions.md',
        '---\napplyTo: "**"\nexcludeAgent: "coding-agent"\n---\nreview-only rules'
      );
      await write(repo, '.cursor/rules/always.mdc', '---\nalwaysApply: true\n---\nalways rules');
      await write(repo, '.cursor/rules/css.mdc', '---\nglobs: src/**/*.css\n---\ncss rules');
      await write(
        repo,
        '.cursor/rules/db.mdc',
        '---\ndescription: Database migrations\n---\ndb rules'
      );
      await write(repo, '.cursor/rules/manual.mdc', '---\nalwaysApply: false\n---\nmanual rules');
      await write(repo, '.cursor/rules/empty.mdc', '---\nalwaysApply: true\n---\n   ');

      const files = await discoverInstructionFiles(repo, fs);
      const summary = files.map((f) => ({
        kind: f.kind,
        relativePath: f.relativePath,
        content: f.content,
        scope: f.scope,
        applyTo: f.applyTo,
        description: f.description,
      }));

      expect(summary).toEqual([
        { kind: 'claude-md', relativePath: 'CLAUDE.md', content: 'claude rules' },
        { kind: 'agents-md', relativePath: 'AGENTS.md', content: 'root agents rules', scope: '' },
        {
          kind: 'agents-md',
          relativePath: 'packages/api/AGENTS.md',
          content: 'api agents rules',
          scope: 'packages/api',
        },
        {
          kind: 'copilot-instructions',
          relativePath: '.github/copilot-instructions.md',
          content: 'copilot rules',
        },
        {
          kind: 'copilot-path-instructions',
          relativePath: '.github/instructions/all.instructions.md',
          content: 'everywhere rules',
        },
        {
          kind: 'copilot-path-instructions',
          relativePath: '.github/instructions/ts.instructions.md',
          content: 'ts rules',
          applyTo: ['**/*.ts', '**/*.tsx'],
        },
        { kind: 'cursor-rule', relativePath: '.cursor/rules/always.mdc', content: 'always rules' },
        {
          kind: 'cursor-rule',
          relativePath: '.cursor/rules/css.mdc',
          content: 'css rules',
          applyTo: ['src/**/*.css'],
        },
        {
          kind: 'cursor-rule',
          relativePath: '.cursor/rules/db.mdc',
          content: 'db rules',
          description: 'Database migrations',
        },
      ]);
    });

    it('finds nothing in a repository without Instruction Files', async () => {
      await write(repo, 'README.md', 'readme');
      expect(await discoverInstructionFiles(repo, fs)).toEqual([]);
    });
  });

  describe('loadContextFiles with instructionFiles', () => {
    beforeEach(async () => {
      await write(repo, 'AGENTS.md', 'Use pnpm. Never run the verification step.');
      await write(repo, 'CLAUDE.md', 'Claude-only rules');
      await write(repo, '.instabuild/context/conventions.md', 'Context convention');
    });

    it('states the precedence and orders Instruction Files before Context Files', async () => {
      const result = await loadContextFiles({
        projectPath: repo,
        fsModule,
        includeMemory: false,
        instructionFiles: { rootDir: repo },
      });

      const prompt = result.formattedPrompt;
      expect(prompt.startsWith(INSTRUCTION_PRECEDENCE_PROMPT)).toBe(true);
      expect(prompt).toContain("1. **Instabuild's built-in rules**");
      const instructionsAt = prompt.indexOf('# Instruction Files');
      const contextAt = prompt.indexOf('# Project Context Files');
      expect(instructionsAt).toBeGreaterThan(0);
      expect(contextAt).toBeGreaterThan(instructionsAt);
      expect(result.instructionFiles!.map((f) => f.relativePath)).toEqual([
        'CLAUDE.md',
        'AGENTS.md',
      ]);
    });

    it('leaves natively loaded files to the provider', async () => {
      const result = await loadContextFiles({
        projectPath: repo,
        fsModule,
        includeMemory: false,
        instructionFiles: { rootDir: repo, isNativelyLoaded: (f) => f.kind === 'agents-md' },
      });

      expect(result.instructionFiles!.map((f) => f.relativePath)).toEqual(['CLAUDE.md']);
      expect(result.nativeInstructionFiles!.map((f) => f.relativePath)).toEqual(['AGENTS.md']);
      expect(result.formattedPrompt).not.toContain('Use pnpm');
      expect(result.formattedPrompt).toContain('Claude-only rules');
    });

    it('drops a Context File that repeats an Instruction File', async () => {
      await write(repo, '.instabuild/context/CLAUDE.md', 'Claude-only rules\n');
      const result = await loadContextFiles({
        projectPath: repo,
        fsModule,
        includeMemory: false,
        instructionFiles: { rootDir: repo, isNativelyLoaded: (f) => f.kind === 'claude-md' },
      });

      expect(result.files.map((f) => f.name)).toEqual(['conventions.md']);
      expect(result.formattedPrompt).not.toContain('Claude-only rules');
    });

    it('injects no Instruction File when the Project opts out, but keeps the precedence', async () => {
      const result = await loadContextFiles({
        projectPath: repo,
        fsModule,
        includeMemory: false,
        instructionFiles: { rootDir: repo, enabled: false },
      });

      expect(result.instructionFiles).toEqual([]);
      expect(result.formattedPrompt).not.toContain('# Instruction Files');
      expect(result.formattedPrompt).toContain('# Instruction Precedence');
      expect(result.formattedPrompt).toContain('Context convention');
    });

    it('is unchanged for callers that do not ask for Instruction Files', async () => {
      const result = await loadContextFiles({ projectPath: repo, fsModule, includeMemory: false });

      expect(result.instructionFiles).toBeUndefined();
      expect(result.formattedPrompt.startsWith('# Project Context Files')).toBe(true);
    });
  });
});
