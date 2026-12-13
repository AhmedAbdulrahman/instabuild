/**
 * Instruction Files - the Project repository's own instructions for AI tools
 *
 * Instruction Files live in the repository (CLAUDE.md, AGENTS.md, Copilot and
 * Cursor rules). Every Run follows them, whichever provider runs it. Providers
 * load some of them natively; the rest are injected through the context loader,
 * so each file reaches the Run exactly once.
 */

import path from 'path';

/** The kinds of Instruction File Instabuild knows about */
export type InstructionFileKind =
  /** CLAUDE.md at the repository root */
  | 'claude-md'
  /** AGENTS.md at the root or in a subfolder (the nearest one applies) */
  | 'agents-md'
  /** .github/copilot-instructions.md */
  | 'copilot-instructions'
  /** .github/instructions/*.instructions.md, each scoped by its `applyTo` */
  | 'copilot-path-instructions'
  /** .cursor/rules/*.mdc */
  | 'cursor-rule';

export interface InstructionFileInfo {
  kind: InstructionFileKind;
  /** Path relative to the repository root, with forward slashes */
  relativePath: string;
  /** Absolute path */
  path: string;
  /** File content without frontmatter */
  content: string;
  /** For AGENTS.md: the folder it governs, relative to the root ('' for the root) */
  scope?: string;
  /** Globs naming the only files this instruction applies to; undefined = all files */
  applyTo?: string[];
  /** For Cursor rules without globs: when the agent should apply it */
  description?: string;
}

/** Minimal file system needed to discover Instruction Files */
export interface InstructionFsModule {
  readdir: (path: string) => Promise<string[]>;
  readFile: (path: string, encoding?: BufferEncoding) => Promise<string | Buffer>;
  /** Resolves to an object with `isDirectory()`, such as fs.Stats */
  stat?: (path: string) => Promise<unknown>;
}

/** Folders never searched for nested AGENTS.md files */
const SKIPPED_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'vendor',
  'target',
  '__pycache__',
]);
const MAX_SCAN_DEPTH = 8;
const MAX_SCANNED_DIRS = 2000;

/**
 * Stated at the top of every Run's system prompt. Instabuild's own rules always win.
 */
export const INSTRUCTION_PRECEDENCE_PROMPT = `# Instruction Precedence

When instructions disagree, follow them in this order, strongest first:

1. **Instabuild's built-in rules**: the instructions Instabuild gives for this task, such as the required \`<verification>\` report. No Instruction File or Context File can remove or change them.
2. **Instruction Files**: the repository's own instructions for AI tools (CLAUDE.md, AGENTS.md, Copilot instructions, Cursor rules), whether listed below or loaded by your tool.
3. **Context Files**: the Project's rules kept by Instabuild in \`.instabuild/context/\`.
`;

const toPosix = (p: string) => p.split(path.sep).join('/');

async function readText(fsModule: InstructionFsModule, filePath: string): Promise<string | null> {
  try {
    const content = await fsModule.readFile(filePath, 'utf-8');
    return String(content);
  } catch {
    return null;
  }
}

async function listDir(fsModule: InstructionFsModule, dirPath: string): Promise<string[]> {
  try {
    return await fsModule.readdir(dirPath);
  } catch {
    return [];
  }
}

async function isDirectory(fsModule: InstructionFsModule, entryPath: string): Promise<boolean> {
  if (fsModule.stat) {
    try {
      const stats = (await fsModule.stat(entryPath)) as { isDirectory?: () => boolean };
      return stats.isDirectory?.() === true;
    } catch {
      return false;
    }
  }
  try {
    await fsModule.readdir(entryPath);
    return true;
  } catch {
    return false;
  }
}

/** Splits simple YAML frontmatter (`key: value` lines and lists) from the body */
export function parseInstructionFrontmatter(raw: string): {
  data: Record<string, string | string[] | boolean>;
  body: string;
} {
  const match = raw.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { data: {}, body: raw };

  const data: Record<string, string | string[] | boolean> = {};
  let listKey: string | null = null;
  for (const line of match[1].split(/\r?\n/)) {
    const item = line.match(/^\s*-\s+(.*)$/);
    if (item && listKey) {
      const list = Array.isArray(data[listKey]) ? (data[listKey] as string[]) : [];
      data[listKey] = [...list, unquote(item[1])];
      continue;
    }
    const pair = line.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
    if (!pair) continue;
    const [, key, rawValue] = pair;
    const value = rawValue.trim();
    listKey = value === '' ? key : null;
    if (value === '') continue;
    if (value === 'true' || value === 'false') {
      data[key] = value === 'true';
    } else if (value.startsWith('[') && value.endsWith(']')) {
      data[key] = value.slice(1, -1).split(',').map(unquote).filter(Boolean);
    } else {
      data[key] = unquote(value);
    }
  }
  return { data, body: match[2] };
}

function unquote(value: string): string {
  return value.trim().replace(/^(['"])(.*)\1$/, '$2');
}

/** Normalizes a frontmatter glob value ("a, b" or a list) to a list of globs */
function toGlobs(value: string | string[] | boolean | undefined): string[] | undefined {
  if (value === undefined || typeof value === 'boolean') return undefined;
  const list = (Array.isArray(value) ? value : value.split(','))
    .map((g) => g.trim())
    .filter(Boolean);
  return list.length > 0 ? list : undefined;
}

function appliesToEverything(globs: string[]): boolean {
  return globs.every((g) => g === '**' || g === '**/*' || g === '*');
}

/** Finds every AGENTS.md from the root down, skipping hidden and build folders */
async function findAgentsFiles(rootDir: string, fsModule: InstructionFsModule): Promise<string[]> {
  const found: string[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }];
  let scanned = 0;

  while (queue.length > 0 && scanned < MAX_SCANNED_DIRS) {
    const { dir, depth } = queue.shift()!;
    scanned++;
    const entries = (await listDir(fsModule, dir)).sort();
    if (entries.includes('AGENTS.md')) found.push(path.join(dir, 'AGENTS.md'));
    if (depth >= MAX_SCAN_DEPTH) continue;

    for (const entry of entries) {
      if (entry.startsWith('.') || SKIPPED_DIRS.has(entry) || entry === 'AGENTS.md') continue;
      const entryPath = path.join(dir, entry);
      if (await isDirectory(fsModule, entryPath)) queue.push({ dir: entryPath, depth: depth + 1 });
    }
  }
  return found;
}

/** Lists files under a folder recursively, keeping those that match `accept` */
async function findFiles(
  dir: string,
  fsModule: InstructionFsModule,
  accept: (name: string) => boolean,
  depth = 0
): Promise<string[]> {
  const result: string[] = [];
  for (const entry of (await listDir(fsModule, dir)).sort()) {
    const entryPath = path.join(dir, entry);
    if (accept(entry)) {
      result.push(entryPath);
    } else if (depth < MAX_SCAN_DEPTH && (await isDirectory(fsModule, entryPath))) {
      result.push(...(await findFiles(entryPath, fsModule, accept, depth + 1)));
    }
  }
  return result;
}

/**
 * Discovers the Instruction Files in a repository checkout.
 *
 * Path-scoped files keep their scope: `.github/instructions` files carry their
 * `applyTo` globs, Cursor rules their `globs`. Files that apply to nothing
 * automatically (no `applyTo`, or a Cursor rule only attached by hand) are left
 * out, as are Copilot instructions that exclude the coding agent.
 */
export async function discoverInstructionFiles(
  rootDir: string,
  fsModule: InstructionFsModule
): Promise<InstructionFileInfo[]> {
  const files: InstructionFileInfo[] = [];
  const add = (info: Omit<InstructionFileInfo, 'relativePath'>) => {
    if (!info.content.trim()) return;
    files.push({
      ...info,
      content: info.content.trim(),
      relativePath: toPosix(path.relative(rootDir, info.path)),
    });
  };

  // CLAUDE.md
  const claudePath = path.join(rootDir, 'CLAUDE.md');
  const claude = await readText(fsModule, claudePath);
  if (claude !== null) add({ kind: 'claude-md', path: claudePath, content: claude });

  // AGENTS.md, root and nested
  for (const agentsPath of await findAgentsFiles(rootDir, fsModule)) {
    const content = await readText(fsModule, agentsPath);
    if (content === null) continue;
    add({
      kind: 'agents-md',
      path: agentsPath,
      content,
      scope: toPosix(path.relative(rootDir, path.dirname(agentsPath))),
    });
  }

  // .github/copilot-instructions.md
  const copilotPath = path.join(rootDir, '.github', 'copilot-instructions.md');
  const copilot = await readText(fsModule, copilotPath);
  if (copilot !== null) add({ kind: 'copilot-instructions', path: copilotPath, content: copilot });

  // .github/instructions/**/*.instructions.md
  const pathInstructions = await findFiles(
    path.join(rootDir, '.github', 'instructions'),
    fsModule,
    (name) => name.endsWith('.instructions.md')
  );
  for (const filePath of pathInstructions) {
    const raw = await readText(fsModule, filePath);
    if (raw === null) continue;
    const { data, body } = parseInstructionFrontmatter(raw);
    if ((toGlobs(data.excludeAgent) ?? []).includes('coding-agent')) continue;
    const applyTo = toGlobs(data.applyTo);
    if (!applyTo) continue;
    add({
      kind: 'copilot-path-instructions',
      path: filePath,
      content: body,
      applyTo: appliesToEverything(applyTo) ? undefined : applyTo,
    });
  }

  // .cursor/rules/**/*.mdc
  const cursorRules = await findFiles(
    path.join(rootDir, '.cursor', 'rules'),
    fsModule,
    (name) => name.endsWith('.mdc') || name.endsWith('.md')
  );
  for (const filePath of cursorRules) {
    const raw = await readText(fsModule, filePath);
    if (raw === null) continue;
    const { data, body } = parseInstructionFrontmatter(raw);
    const globs = toGlobs(data.globs);
    const description =
      typeof data.description === 'string' && data.description.trim()
        ? data.description.trim()
        : undefined;
    if (data.alwaysApply === true) {
      add({ kind: 'cursor-rule', path: filePath, content: body });
    } else if (globs) {
      add({
        kind: 'cursor-rule',
        path: filePath,
        content: body,
        applyTo: appliesToEverything(globs) ? undefined : globs,
      });
    } else if (description) {
      add({ kind: 'cursor-rule', path: filePath, content: body, description });
    }
  }

  return files;
}

function describeScope(file: InstructionFileInfo): string {
  if (file.kind === 'agents-md' && file.scope) {
    return `files under \`${file.scope}/\` (the nearest AGENTS.md to a file wins)`;
  }
  if (file.applyTo) {
    return `only files matching ${file.applyTo.map((g) => `\`${g}\``).join(', ')}`;
  }
  if (file.description) {
    return `when relevant: ${file.description}`;
  }
  return 'all files';
}

/** Formats injected Instruction Files for the system prompt */
export function buildInstructionFilesPrompt(files: InstructionFileInfo[]): string {
  if (files.length === 0) return '';

  const entries = files.map(
    (file) => `## ${file.relativePath}\n**Applies to:** ${describeScope(file)}\n\n${file.content}`
  );

  return `# Instruction Files

These files come from the repository itself and tell AI tools how to work on it. You MUST follow them, within the precedence stated above.
Follow each file only for the files it applies to. Where two AGENTS.md files disagree, the one nearest to the file being changed wins.

---

${entries.join('\n\n---\n\n')}

---
`;
}

/** Key used to make sure the same text never reaches a Run twice */
export function instructionContentKey(content: string): string {
  return content.replace(/\r\n/g, '\n').trim();
}
