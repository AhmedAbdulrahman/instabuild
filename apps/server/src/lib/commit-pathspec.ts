/**
 * Git arguments for every commit Instabuild makes. A Feature's commit holds only the Feature's
 * changes, never Instabuild's own data (`.instabuild/`: events, notifications, agent output,
 * memory, feature.json backups). Use these instead of a bare `git add -A` or `git status`, so a
 * Run that only touched `.instabuild/` has nothing to commit.
 */

/** Pathspec that leaves out Instabuild's own data folder */
export const EXCLUDE_INSTABUILD_PATHSPEC = ':(exclude).instabuild';

/** `git add -A` for the whole checkout except `.instabuild/` */
export const STAGE_ALL_ARGS: string[] = ['add', '-A', '--', '.', EXCLUDE_INSTABUILD_PATHSPEC];

/** `git status --porcelain` that ignores `.instabuild/`: empty output means nothing to commit */
export const STATUS_ARGS: string[] = [
  'status',
  '--porcelain',
  '--',
  '.',
  EXCLUDE_INSTABUILD_PATHSPEC,
];

/** Whether a repository-relative path is inside Instabuild's data folder */
export function isInstabuildPath(file: string): boolean {
  const normalized = file.replace(/\\/g, '/').replace(/^\.\//, '');
  return normalized === '.instabuild' || normalized.startsWith('.instabuild/');
}
