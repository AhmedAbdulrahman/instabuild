/**
 * Legacy project data folder migration (migration code).
 *
 * Instabuild used to be called Automaker and kept each Project's data (Features,
 * Memory, Context files, settings, ...) in `<project>/.automaker/`. The folder is
 * now `<project>/.instabuild/`. This is the only place in the source that knows
 * the old folder name. It can be deleted, together with its callers in
 * `paths.ts` and `security.ts`, once the deprecation window for the old name has
 * passed.
 *
 * Rules (a bad migration would lose a user's Features and Memory, so these are strict):
 * - Only `.automaker` exists: move it to `.instabuild` (a rename, which is atomic on
 *   one filesystem). If the rename fails across devices, copy, verify, then delete.
 * - Only `.instabuild` exists: nothing to do.
 * - Both exist: touch nothing. `.instabuild` wins and the old folder is left in place.
 * - The move fails: keep using the old folder and warn. Never delete before verifying.
 * - The first access of a Project resolves it; the result is remembered per process.
 *   Everything here is synchronous, so two requests in this process cannot interleave,
 *   and a second process racing us is handled by re-reading the state when the
 *   rename loses.
 */

import fs from 'node:fs';
import path from 'node:path';

/** Name of the Project data folder before the rename. */
export const LEGACY_DATA_DIR_NAME = '.automaker';
/** Name of the Project data folder. */
export const DATA_DIR_NAME = '.instabuild';

export type LegacyDataDirOutcome =
  /** Neither folder exists yet; `.instabuild` is used (and will be created on demand). */
  | 'none'
  /** Only `.instabuild` exists. */
  | 'current-only'
  /** `.automaker` was moved to `.instabuild` (by this or a racing process). */
  | 'migrated'
  /** Both exist; `.instabuild` is used and `.automaker` was left untouched. */
  | 'both-present'
  /** The move failed; the old `.automaker` folder keeps being used. */
  | 'move-failed';

export interface ProjectDataDirResult {
  /** The folder to use for this Project's data. */
  dir: string;
  outcome: LegacyDataDirOutcome;
}

/** The file system operations the migration uses, injectable so tests can simulate failures. */
export type LegacyFsOps = Pick<
  typeof fs,
  | 'lstatSync'
  | 'renameSync'
  | 'cpSync'
  | 'rmSync'
  | 'readdirSync'
  | 'readFileSync'
  | 'writeFileSync'
>;

export interface LegacyMigrationLog {
  info: (message: string) => void;
  warn: (message: string) => void;
}

export interface LegacyMigrationOptions {
  ops?: LegacyFsOps;
  /** Receives the one-time notices. Defaults to console. */
  log?: LegacyMigrationLog;
}

const PREFIX = '[instabuild]';

const defaultLog: LegacyMigrationLog = {
  info: (message) => console.info(`${PREFIX} ${message}`),
  warn: (message) => console.warn(`${PREFIX} ${message}`),
};

function errorCode(error: unknown): string | undefined {
  return error !== null && typeof error === 'object' && 'code' in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function existsNoFollow(ops: LegacyFsOps, target: string): boolean {
  try {
    ops.lstatSync(target);
    return true;
  } catch (error) {
    if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') return false;
    // Anything else (EACCES, ...) means we cannot tell. Treat as present so we never
    // act on a guess.
    return true;
  }
}

/** Relative path, type and size of everything under `root`, sorted. */
function describeTree(ops: LegacyFsOps, root: string): string[] {
  const entries: string[] = [];
  const walk = (dir: string, rel: string): void => {
    for (const entry of ops.readdirSync(dir, { withFileTypes: true })) {
      const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        entries.push(`${entryRel}|d`);
        walk(full, entryRel);
      } else {
        const size = ops.lstatSync(full).size;
        entries.push(`${entryRel}|${entry.isSymbolicLink() ? 'l' : 'f'}|${size}`);
      }
    }
  };
  walk(root, '');
  return entries.sort();
}

function sameTree(ops: LegacyFsOps, a: string, b: string): boolean {
  const left = describeTree(ops, a);
  const right = describeTree(ops, b);
  return left.length === right.length && left.every((entry, i) => entry === right[i]);
}

type MoveResult = { ok: true; removedOld: boolean } | { ok: false; error: unknown };

/** Copy, verify, rename into place, then delete the old folder. Never deletes before verifying. */
function copyThenDelete(
  ops: LegacyFsOps,
  legacyDir: string,
  currentDir: string,
  projectPath: string
): MoveResult {
  const staging = path.join(projectPath, `${DATA_DIR_NAME}.migrating-${process.pid}-${Date.now()}`);
  try {
    ops.cpSync(legacyDir, staging, {
      recursive: true,
      errorOnExist: true,
      preserveTimestamps: true,
      verbatimSymlinks: true,
    });
    if (!sameTree(ops, legacyDir, staging)) {
      throw new Error('the copy does not match the original');
    }
    ops.renameSync(staging, currentDir);
  } catch (error) {
    try {
      ops.rmSync(staging, { recursive: true, force: true });
    } catch {
      // Leave the staging folder behind rather than risk anything else.
    }
    return { ok: false, error };
  }

  // The copy is verified and in place. Removing the old folder is best effort: if it
  // fails the Project is simply in the "both present" state, and nothing is lost.
  try {
    ops.rmSync(legacyDir, { recursive: true, force: true });
    return { ok: true, removedOld: true };
  } catch {
    return { ok: true, removedOld: false };
  }
}

function moveLegacyDir(
  ops: LegacyFsOps,
  legacyDir: string,
  currentDir: string,
  projectPath: string
): MoveResult {
  try {
    ops.renameSync(legacyDir, currentDir);
    return { ok: true, removedOld: true };
  } catch (error) {
    if (errorCode(error) === 'EXDEV') {
      return copyThenDelete(ops, legacyDir, currentDir, projectPath);
    }
    return { ok: false, error };
  }
}

// ---------------------------------------------------------------------------
// .gitignore
// ---------------------------------------------------------------------------

/** Matches `.automaker` as a path segment in a gitignore pattern, e.g. `/.automaker/*`. */
const LEGACY_PATTERN = /(^|[!/*])\.automaker(?=[/*]|$)/;

/**
 * Add the `.instabuild` twin of every `.automaker` pattern in the Project's
 * `.gitignore`, right after the original. The user's own lines are never removed.
 * Returns true when the file changed.
 */
export function updateGitignoreForDataDir(
  projectPath: string,
  ops: LegacyFsOps = fs,
  log: LegacyMigrationLog = defaultLog
): boolean {
  const gitignorePath = path.join(projectPath, '.gitignore');
  try {
    const original = ops.readFileSync(gitignorePath, 'utf-8');
    const eol = original.includes('\r\n') ? '\r\n' : '\n';
    const lines = original.split(/\r?\n/);
    const present = new Set(lines.map((line) => line.trim()));

    let changed = false;
    const result: string[] = [];
    for (const line of lines) {
      result.push(line);
      const trimmed = line.trim();
      if (trimmed.startsWith('#') || !LEGACY_PATTERN.test(trimmed)) continue;
      const twin = line.replace(/\.automaker(?=[/*]|\s*$)/, DATA_DIR_NAME);
      if (twin !== line && !present.has(twin.trim())) {
        present.add(twin.trim());
        result.push(twin);
        changed = true;
      }
    }

    if (changed) ops.writeFileSync(gitignorePath, result.join(eol), 'utf-8');
    return changed;
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') {
      log.warn(`Could not update ${gitignorePath} for ${DATA_DIR_NAME}: ${describeError(error)}`);
    }
    return false;
  }
}

// ---------------------------------------------------------------------------
// Migration
// ---------------------------------------------------------------------------

/**
 * Resolve the data folder of a Project, migrating `.automaker` first when needed.
 * Uncached; use {@link resolveProjectDataDir} in application code.
 */
export function migrateProjectDataDir(
  projectPath: string,
  options: LegacyMigrationOptions = {}
): ProjectDataDirResult {
  const ops = options.ops ?? fs;
  const log = options.log ?? defaultLog;
  const legacyDir = path.join(projectPath, LEGACY_DATA_DIR_NAME);
  const currentDir = path.join(projectPath, DATA_DIR_NAME);

  let moveFailure: unknown;
  // Two passes: the second only happens when another process changed the folders
  // between our check and our rename.
  for (let attempt = 0; attempt < 2; attempt++) {
    const hasLegacy = existsNoFollow(ops, legacyDir);
    const hasCurrent = existsNoFollow(ops, currentDir);

    if (!hasLegacy) {
      if (!hasCurrent) return { dir: currentDir, outcome: 'none' };
      // After a lost race, a racing process just finished moving it.
      if (attempt > 0) updateGitignoreForDataDir(projectPath, ops, log);
      return { dir: currentDir, outcome: attempt > 0 ? 'migrated' : 'current-only' };
    }

    if (hasCurrent) {
      log.warn(
        `Both ${LEGACY_DATA_DIR_NAME} and ${DATA_DIR_NAME} exist in ${projectPath}. ` +
          `Using ${DATA_DIR_NAME}; the old ${LEGACY_DATA_DIR_NAME} folder was left in place ` +
          `and nothing was merged or deleted. Review it and remove it when you are ready.`
      );
      updateGitignoreForDataDir(projectPath, ops, log);
      return { dir: currentDir, outcome: 'both-present' };
    }

    const moved = moveLegacyDir(ops, legacyDir, currentDir, projectPath);
    if (moved.ok) {
      log.info(
        `Moved the project data folder ${LEGACY_DATA_DIR_NAME} to ${DATA_DIR_NAME} in ${projectPath}.`
      );
      if (!moved.removedOld) {
        log.warn(
          `The data was copied and verified, but the old ${LEGACY_DATA_DIR_NAME} folder in ` +
            `${projectPath} could not be removed. It was left in place.`
        );
      }
      updateGitignoreForDataDir(projectPath, ops, log);
      return { dir: currentDir, outcome: 'migrated' };
    }
    moveFailure = moved.error;
  }

  log.warn(
    `Could not move ${LEGACY_DATA_DIR_NAME} to ${DATA_DIR_NAME} in ${projectPath} ` +
      `(${describeError(moveFailure)}). Continuing to use ${LEGACY_DATA_DIR_NAME}; no data was changed.`
  );
  return { dir: legacyDir, outcome: 'move-failed' };
}

const resolved = new Map<string, ProjectDataDirResult>();

/**
 * The data folder to use for a Project. The first call for a Project migrates
 * `.automaker` if needed and logs once; later calls return the remembered answer.
 * While neither folder exists nothing is remembered, so the folder is checked again.
 */
export function resolveProjectDataDir(projectPath: string): ProjectDataDirResult {
  const key = path.resolve(projectPath);
  const known = resolved.get(key);
  if (known) {
    // Hand back the path in the caller's own form (relative stays relative).
    return { ...known, dir: path.join(projectPath, path.basename(known.dir)) };
  }

  const result = migrateProjectDataDir(projectPath);
  if (result.outcome !== 'none') resolved.set(key, result);
  return result;
}

/**
 * Migrate the Project that owns `anyPath`, when `anyPath` is inside a `.instabuild`
 * folder. Used for paths that reach the server as plain strings (for example from the
 * UI), so that nothing creates `.instabuild` next to a still-unmigrated `.automaker`.
 * Never throws.
 */
export function migrateLegacyDataDirForPath(anyPath: string): void {
  try {
    const match = /^(.*?)[\\/]\.instabuild(?:[\\/]|$)/.exec(path.resolve(anyPath));
    if (!match) return;
    resolveProjectDataDir(match[1] || path.sep);
  } catch {
    // A migration problem must never break the file operation that triggered it.
  }
}

/** Test helper: forget which Projects were already resolved. */
export function resetLegacyDataDirState(): void {
  resolved.clear();
}
