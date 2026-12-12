/**
 * Finds a repository's pull request templates the way GitHub does.
 *
 * GitHub looks for `pull_request_template.md` (any letter case) in `.github/`,
 * the repository root and `docs/`, and for several templates in a
 * `PULL_REQUEST_TEMPLATE/` folder in the same places.
 */

import fs from 'fs/promises';
import path from 'path';

export interface PRTemplate {
  /** Path relative to the repository root, using `/` separators. Unique per repo. */
  id: string;
  /** File name, for display */
  name: string;
  content: string;
}

/** Searched in this order, like GitHub: `.github/`, then the root, then `docs/` */
const TEMPLATE_DIRS = ['.github', '', 'docs'];

const SINGLE_TEMPLATE_FILE = /^pull_request_template\.(md|txt)$/i;
const TEMPLATE_FOLDER = /^pull_request_template$/i;
const FOLDER_TEMPLATE_FILE = /\.(md|txt)$/i;

async function listEntries(dir: string) {
  try {
    return await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function readTemplate(repoRoot: string, relativePath: string): Promise<PRTemplate | null> {
  try {
    const content = await fs.readFile(path.join(repoRoot, relativePath), 'utf-8');
    if (!content.trim()) return null;
    return { id: relativePath, name: path.posix.basename(relativePath), content };
  } catch {
    return null;
  }
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/**
 * All PR templates in the repository, most preferred first: in each location a
 * single template file comes before the templates in a folder.
 */
export async function findPRTemplates(repoRoot: string): Promise<PRTemplate[]> {
  const paths: string[] = [];

  for (const dir of TEMPLATE_DIRS) {
    const entries = (await listEntries(path.join(repoRoot, dir))).sort(byName);

    for (const entry of entries) {
      if (entry.isFile() && SINGLE_TEMPLATE_FILE.test(entry.name)) {
        paths.push(path.posix.join(dir, entry.name));
      }
    }

    for (const folder of entries) {
      if (!folder.isDirectory() || !TEMPLATE_FOLDER.test(folder.name)) continue;
      const folderPath = path.posix.join(dir, folder.name);
      const files = (await listEntries(path.join(repoRoot, folderPath))).sort(byName);
      for (const file of files) {
        if (file.isFile() && FOLDER_TEMPLATE_FILE.test(file.name)) {
          paths.push(path.posix.join(folderPath, file.name));
        }
      }
    }
  }

  const templates = await Promise.all(paths.map((p) => readTemplate(repoRoot, p)));
  return templates.filter((t): t is PRTemplate => t !== null);
}

/**
 * The template to fill. `templateId` is the user's pick: undefined means the
 * default (the first one found), an empty string means no template.
 */
export function selectPRTemplate(templates: PRTemplate[], templateId?: string): PRTemplate | null {
  if (templateId === '') return null;
  return templates.find((t) => t.id === templateId) ?? templates[0] ?? null;
}
