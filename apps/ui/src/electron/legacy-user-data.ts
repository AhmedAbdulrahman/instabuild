/**
 * Legacy Electron userData migration (migration code).
 *
 * Instabuild used to be called Automaker, and the desktop app kept its settings,
 * credentials, API key, sessions and Chromium profile (cookies, localStorage) in
 * `<appData>/Automaker`. The folder is now `<appData>/Instabuild`. This is the only
 * place in the Electron main process that knows the old folder name. It can be
 * deleted, together with its call in `main.ts`, once the deprecation window has passed.
 *
 * `<appData>` is Electron's `app.getPath('appData')`:
 * macOS `~/Library/Application Support`, Windows `%APPDATA%`, Linux `~/.config`.
 *
 * Rules (a bad migration would lose a user's settings and login, so these are strict):
 * - The new folder holds app data already: use it, leave the old folder untouched.
 * - The new folder is missing, empty, or holds only Chromium leftovers, and the old
 *   folder exists: copy the old folder over (never overwriting), verify every copied
 *   file by size, and log once. The old folder is never modified or deleted.
 * - The copy or the verification fails: undo only what this run created and keep
 *   using the old folder. Nothing is lost.
 * - Neither exists: use the new folder.
 * Everything is synchronous and must run before anything reads or writes the store.
 */

import fs from 'node:fs';
import path from 'node:path';

/** Name of the userData folder before the rename. */
export const LEGACY_USER_DATA_DIR_NAME = 'Automaker';
/** Name of the userData folder. */
export const USER_DATA_DIR_NAME = 'Instabuild';

/** Files and folders that mean "this folder holds real app data". */
const APP_DATA_ENTRIES = [
  'settings.json',
  'credentials.json',
  'sessions-metadata.json',
  'agent-sessions',
  '.api-key',
  '.sessions',
  'window-bounds.json',
];

/** Caches and process locks that are neither worth copying nor safe to copy. */
const SKIPPED_ENTRIES = new Set([
  'SingletonLock',
  'SingletonCookie',
  'SingletonSocket',
  'lockfile',
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GrShaderCache',
  'ShaderCache',
  'Crashpad',
]);

export type LegacyUserDataOutcome =
  /** Neither folder exists; the new one is used. */
  | 'none'
  /** The new folder already holds app data; the old one (if any) was left untouched. */
  | 'current-only'
  /** The old folder was copied to the new one and verified. */
  | 'migrated'
  /** The migration failed and was rolled back; the old folder keeps being used. */
  | 'failed';

export interface UserDataResolution {
  /** The folder to use as Electron's userData path. */
  dir: string;
  outcome: LegacyUserDataOutcome;
}

/** The file system operations the migration uses, injectable so tests can simulate failures. */
export type LegacyUserDataFsOps = Pick<
  typeof fs,
  'existsSync' | 'statSync' | 'readdirSync' | 'mkdirSync' | 'cpSync' | 'rmSync'
>;

export interface LegacyUserDataLog {
  info: (message: string) => void;
  warn: (message: string) => void;
}

export interface LegacyUserDataOptions {
  ops?: LegacyUserDataFsOps;
  log?: LegacyUserDataLog;
}

export function getLegacyUserDataPath(appDataPath: string): string {
  return path.join(appDataPath, LEGACY_USER_DATA_DIR_NAME);
}

export function getUserDataPath(appDataPath: string): string {
  return path.join(appDataPath, USER_DATA_DIR_NAME);
}

function isDirectory(ops: LegacyUserDataFsOps, dir: string): boolean {
  try {
    return ops.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function hasAppData(ops: LegacyUserDataFsOps, dir: string): boolean {
  if (!isDirectory(ops, dir)) return false;
  return APP_DATA_ENTRIES.some((entry) => ops.existsSync(path.join(dir, entry)));
}

/** Compare the copied tree to the source: same files, same sizes. Throws on a mismatch. */
function verifyCopy(
  ops: LegacyUserDataFsOps,
  src: string,
  dest: string,
  createdAt: (entry: string) => boolean
): void {
  for (const entry of ops.readdirSync(src, { withFileTypes: true })) {
    if (SKIPPED_ENTRIES.has(entry.name)) continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (!createdAt(entry.name)) continue;
    if (entry.isDirectory()) {
      if (!isDirectory(ops, to)) throw new Error(`missing directory ${to}`);
      verifyCopy(ops, from, to, () => true);
    } else if (entry.isFile()) {
      if (!ops.existsSync(to) || ops.statSync(to).size !== ops.statSync(from).size) {
        throw new Error(`missing or truncated file ${to}`);
      }
    }
  }
}

/**
 * Pick the userData folder, migrating the legacy one first when needed.
 * Never throws and never modifies the legacy folder.
 */
export function resolveUserDataDir(
  appDataPath: string,
  options: LegacyUserDataOptions = {}
): UserDataResolution {
  const ops = options.ops ?? fs;
  const log = options.log ?? { info: console.info, warn: console.warn };
  const newDir = getUserDataPath(appDataPath);
  const legacyDir = getLegacyUserDataPath(appDataPath);

  if (hasAppData(ops, newDir)) {
    return { dir: newDir, outcome: 'current-only' };
  }
  if (!isDirectory(ops, legacyDir)) {
    return { dir: newDir, outcome: 'none' };
  }

  const newDirExisted = ops.existsSync(newDir);
  const created: string[] = [];
  try {
    ops.mkdirSync(newDir, { recursive: true });
    const preExisting = new Set(newDirExisted ? ops.readdirSync(newDir) : []);
    for (const entry of ops.readdirSync(legacyDir)) {
      if (SKIPPED_ENTRIES.has(entry) || preExisting.has(entry)) continue;
      created.push(entry);
      ops.cpSync(path.join(legacyDir, entry), path.join(newDir, entry), {
        recursive: true,
        errorOnExist: true,
        force: false,
        // Dereferencing keeps the copy self-contained if the old folder held symlinks.
        dereference: true,
      });
    }
    verifyCopy(ops, legacyDir, newDir, (name) => created.includes(name));
    if (!hasAppData(ops, newDir) && hasAppData(ops, legacyDir)) {
      throw new Error('app data missing after copy');
    }
  } catch (error) {
    // Undo only what this run created, then keep using the intact old folder.
    for (const entry of created) {
      try {
        ops.rmSync(path.join(newDir, entry), { recursive: true, force: true });
      } catch {
        // best effort
      }
    }
    if (!newDirExisted) {
      try {
        ops.rmSync(newDir, { recursive: true, force: true });
      } catch {
        // best effort
      }
    }
    log.warn(
      `Could not migrate user data from ${legacyDir} to ${newDir}; keeping the old folder: ${
        (error as Error).message
      }`
    );
    return { dir: legacyDir, outcome: 'failed' };
  }

  log.info(
    `Migrated user data from ${legacyDir} to ${newDir} (${created.length} item(s)); the old folder was left in place.`
  );
  return { dir: newDir, outcome: 'migrated' };
}
