import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  migrateProjectDataDir,
  resolveProjectDataDir,
  resetLegacyDataDirState,
  updateGitignoreForDataDir,
  migrateLegacyDataDirForPath,
  type LegacyFsOps,
} from '../src/legacy-data-dir.js';
import { getInstabuildDir, getFeatureDir } from '../src/paths.js';
import { validatePath } from '../src/security.js';

const OLD = '.automaker';
const NEW = '.instabuild';

function seed(project: string, folder: string, marker = 'x'): void {
  const feature = path.join(project, folder, 'features', 'f1');
  fs.mkdirSync(path.join(feature, 'images'), { recursive: true });
  fs.writeFileSync(path.join(feature, 'feature.json'), JSON.stringify({ id: 'f1', marker }));
  fs.writeFileSync(path.join(feature, 'images', 'a.png'), Buffer.from([1, 2, 3, 4]));
  fs.mkdirSync(path.join(project, folder, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(project, folder, 'memory', 'm.md'), '# memory');
}

function readFeature(project: string, folder: string): { id: string; marker: string } {
  return JSON.parse(
    fs.readFileSync(path.join(project, folder, 'features', 'f1', 'feature.json'), 'utf-8')
  );
}

function makeLog() {
  return { info: vi.fn(), warn: vi.fn() };
}

function errorWithCode(code: string): Error {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

describe('legacy-data-dir', () => {
  let project: string;

  beforeEach(() => {
    resetLegacyDataDirState();
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-data-dir-'));
  });

  afterEach(() => {
    fs.rmSync(project, { recursive: true, force: true });
  });

  describe('old folder only', () => {
    it('moves it to the new name with the data intact and logs once', () => {
      seed(project, OLD, 'keep-me');
      const log = makeLog();

      const result = migrateProjectDataDir(project, { log });

      expect(result).toEqual({ dir: path.join(project, NEW), outcome: 'migrated' });
      expect(fs.existsSync(path.join(project, OLD))).toBe(false);
      expect(readFeature(project, NEW)).toEqual({ id: 'f1', marker: 'keep-me' });
      expect(fs.readFileSync(path.join(project, NEW, 'features', 'f1', 'images', 'a.png'))).toEqual(
        Buffer.from([1, 2, 3, 4])
      );
      expect(fs.readFileSync(path.join(project, NEW, 'memory', 'm.md'), 'utf-8')).toBe('# memory');
      expect(log.info).toHaveBeenCalledTimes(1);
      expect(log.warn).not.toHaveBeenCalled();
    });

    it('is reached through getInstabuildDir and only migrates once', () => {
      seed(project, OLD);
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});

      expect(getInstabuildDir(project)).toBe(path.join(project, NEW));
      expect(getFeatureDir(project, 'f1')).toBe(path.join(project, NEW, 'features', 'f1'));
      expect(readFeature(project, NEW).id).toBe('f1');
      expect(info).toHaveBeenCalledTimes(1);
      info.mockRestore();
    });

    it('migrates when a UI-supplied path inside the new folder is validated first', () => {
      seed(project, OLD);
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});

      migrateLegacyDataDirForPath(path.join(project, NEW, 'context', 'x.md'));

      expect(fs.existsSync(path.join(project, OLD))).toBe(false);
      expect(readFeature(project, NEW).id).toBe('f1');
      info.mockRestore();
    });

    it('migrates when the path goes through validatePath (every secureFs call)', () => {
      seed(project, OLD);
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});

      validatePath(path.join(project, NEW, 'features'));

      expect(fs.existsSync(path.join(project, OLD))).toBe(false);
      expect(readFeature(project, NEW).id).toBe('f1');
      info.mockRestore();
    });

    it('ignores paths outside the data folder', () => {
      seed(project, OLD);
      migrateLegacyDataDirForPath(path.join(project, 'src', 'index.ts'));
      expect(fs.existsSync(path.join(project, OLD))).toBe(true);
    });
  });

  describe('new folder only', () => {
    it('leaves everything untouched', () => {
      seed(project, NEW, 'new');
      const log = makeLog();

      const result = migrateProjectDataDir(project, { log });

      expect(result).toEqual({ dir: path.join(project, NEW), outcome: 'current-only' });
      expect(readFeature(project, NEW).marker).toBe('new');
      expect(log.info).not.toHaveBeenCalled();
      expect(log.warn).not.toHaveBeenCalled();
    });

    it('reports "none" and creates nothing when neither folder exists', () => {
      const log = makeLog();
      const result = migrateProjectDataDir(project, { log });
      expect(result).toEqual({ dir: path.join(project, NEW), outcome: 'none' });
      expect(fs.readdirSync(project)).toEqual([]);
    });
  });

  describe('both folders present', () => {
    it('moves and deletes nothing, uses the new folder, and warns once', () => {
      seed(project, OLD, 'old');
      seed(project, NEW, 'new');
      const log = makeLog();

      const result = migrateProjectDataDir(project, { log });

      expect(result).toEqual({ dir: path.join(project, NEW), outcome: 'both-present' });
      expect(readFeature(project, NEW).marker).toBe('new');
      expect(readFeature(project, OLD).marker).toBe('old');
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(log.warn.mock.calls[0][0]).toContain('left in place');
    });

    it('warns once per process through resolveProjectDataDir', () => {
      seed(project, OLD);
      seed(project, NEW);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      resolveProjectDataDir(project);
      resolveProjectDataDir(project);
      getInstabuildDir(project);

      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    });
  });

  describe('move failure', () => {
    it('keeps using the old folder, warns, and loses nothing', () => {
      seed(project, OLD, 'precious');
      const log = makeLog();
      const ops: LegacyFsOps = {
        ...fs,
        renameSync: () => {
          throw errorWithCode('EACCES');
        },
      };

      const result = migrateProjectDataDir(project, { ops, log });

      expect(result).toEqual({ dir: path.join(project, OLD), outcome: 'move-failed' });
      expect(readFeature(project, OLD).marker).toBe('precious');
      expect(fs.existsSync(path.join(project, NEW))).toBe(false);
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(log.warn.mock.calls[0][0]).toContain('no data was changed');
    });

    it('falls back to copy, verify, delete when rename crosses devices', () => {
      seed(project, OLD, 'across');
      const log = makeLog();
      let first = true;
      const ops: LegacyFsOps = {
        ...fs,
        renameSync: (from, to) => {
          if (first) {
            first = false;
            throw errorWithCode('EXDEV');
          }
          fs.renameSync(from, to);
        },
      };

      const result = migrateProjectDataDir(project, { ops, log });

      expect(result.outcome).toBe('migrated');
      expect(readFeature(project, NEW).marker).toBe('across');
      expect(fs.existsSync(path.join(project, OLD))).toBe(false);
      expect(fs.readdirSync(project).filter((n) => n.includes('migrating'))).toEqual([]);
    });

    it('does not delete the old folder when the copy does not verify', () => {
      seed(project, OLD, 'safe');
      const log = makeLog();
      const ops: LegacyFsOps = {
        ...fs,
        renameSync: () => {
          throw errorWithCode('EXDEV');
        },
        // A truncated copy: drop the images folder.
        cpSync: (src, dest, options) => {
          fs.cpSync(src, dest, options);
          fs.rmSync(path.join(dest, 'features', 'f1', 'images'), { recursive: true });
        },
      };

      const result = migrateProjectDataDir(project, { ops, log });

      expect(result.outcome).toBe('move-failed');
      expect(readFeature(project, OLD).marker).toBe('safe');
      expect(fs.existsSync(path.join(project, OLD, 'features', 'f1', 'images', 'a.png'))).toBe(
        true
      );
      expect(fs.existsSync(path.join(project, NEW))).toBe(false);
      expect(fs.readdirSync(project).filter((n) => n.includes('migrating'))).toEqual([]);
    });

    it('keeps the old folder and warns when it cannot be removed after a verified copy', () => {
      seed(project, OLD, 'kept');
      const log = makeLog();
      let first = true;
      const ops: LegacyFsOps = {
        ...fs,
        renameSync: (from, to) => {
          if (first) {
            first = false;
            throw errorWithCode('EXDEV');
          }
          fs.renameSync(from, to);
        },
        rmSync: (target, options) => {
          if (String(target).endsWith(OLD)) throw errorWithCode('EBUSY');
          fs.rmSync(target, options);
        },
      };

      const result = migrateProjectDataDir(project, { ops, log });

      expect(result.outcome).toBe('migrated');
      expect(readFeature(project, NEW).marker).toBe('kept');
      expect(readFeature(project, OLD).marker).toBe('kept');
      expect(log.warn).toHaveBeenCalledTimes(1);
    });

    it('getInstabuildDir returns the old folder when the move fails', () => {
      seed(project, OLD, 'still-here');
      const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
        throw errorWithCode('EPERM');
      });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      expect(getInstabuildDir(project)).toBe(path.join(project, OLD));
      expect(getFeatureDir(project, 'f1')).toBe(path.join(project, OLD, 'features', 'f1'));
      expect(warn).toHaveBeenCalledTimes(1);

      rename.mockRestore();
      warn.mockRestore();
      expect(readFeature(project, OLD).marker).toBe('still-here');
    });
  });

  describe('concurrent access', () => {
    it('runs one migration when many requests hit the same Project at once', async () => {
      seed(project, OLD, 'race');
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      const rename = vi.spyOn(fs, 'renameSync');

      const dirs = await Promise.all(
        Array.from({ length: 25 }, async () => {
          await Promise.resolve();
          return getInstabuildDir(project);
        })
      );

      expect(new Set(dirs)).toEqual(new Set([path.join(project, NEW)]));
      expect(rename).toHaveBeenCalledTimes(1);
      expect(info).toHaveBeenCalledTimes(1);
      expect(readFeature(project, NEW).marker).toBe('race');
      rename.mockRestore();
      info.mockRestore();
    });

    it('accepts a rename that lost a race to another process', () => {
      seed(project, OLD, 'other-process');
      const log = makeLog();
      const ops: LegacyFsOps = {
        ...fs,
        renameSync: (from, to) => {
          // The other process finishes first; ours then fails.
          fs.renameSync(from, to);
          throw errorWithCode('ENOENT');
        },
      };

      const result = migrateProjectDataDir(project, { ops, log });

      expect(result).toEqual({ dir: path.join(project, NEW), outcome: 'migrated' });
      expect(readFeature(project, NEW).marker).toBe('other-process');
      expect(log.warn).not.toHaveBeenCalled();
    });
  });

  describe('.gitignore', () => {
    const quiet = makeLog();

    it('adds the matching entry next to each old entry and keeps the old ones', () => {
      fs.writeFileSync(
        path.join(project, '.gitignore'),
        ['node_modules', '.automaker/', '/.automaker/*', '!/.automaker/context/', 'dist', ''].join(
          '\n'
        )
      );

      expect(updateGitignoreForDataDir(project, fs, quiet)).toBe(true);

      expect(fs.readFileSync(path.join(project, '.gitignore'), 'utf-8')).toBe(
        [
          'node_modules',
          '.automaker/',
          '.instabuild/',
          '/.automaker/*',
          '/.instabuild/*',
          '!/.automaker/context/',
          '!/.instabuild/context/',
          'dist',
          '',
        ].join('\n')
      );
    });

    it('is idempotent and does not duplicate an existing new entry', () => {
      fs.writeFileSync(
        path.join(project, '.gitignore'),
        '.automaker\n.instabuild\n# .automaker is old\n'
      );

      expect(updateGitignoreForDataDir(project, fs, quiet)).toBe(false);
      expect(fs.readFileSync(path.join(project, '.gitignore'), 'utf-8')).toBe(
        '.automaker\n.instabuild\n# .automaker is old\n'
      );
    });

    it('does nothing without a .gitignore or without an old entry', () => {
      expect(updateGitignoreForDataDir(project, fs, quiet)).toBe(false);
      expect(fs.existsSync(path.join(project, '.gitignore'))).toBe(false);

      fs.writeFileSync(path.join(project, '.gitignore'), 'node_modules\n');
      expect(updateGitignoreForDataDir(project, fs, quiet)).toBe(false);
      expect(fs.readFileSync(path.join(project, '.gitignore'), 'utf-8')).toBe('node_modules\n');
    });

    it('keeps CRLF line endings', () => {
      fs.writeFileSync(path.join(project, '.gitignore'), 'a\r\n.automaker/\r\nb\r\n');
      updateGitignoreForDataDir(project, fs, quiet);
      expect(fs.readFileSync(path.join(project, '.gitignore'), 'utf-8')).toBe(
        'a\r\n.automaker/\r\n.instabuild/\r\nb\r\n'
      );
    });

    it('is updated as part of the migration', () => {
      seed(project, OLD);
      fs.writeFileSync(path.join(project, '.gitignore'), '.automaker/\n');

      migrateProjectDataDir(project, { log: makeLog() });

      expect(fs.readFileSync(path.join(project, '.gitignore'), 'utf-8')).toBe(
        '.automaker/\n.instabuild/\n'
      );
    });

    it('is left alone when the move fails', () => {
      seed(project, OLD);
      fs.writeFileSync(path.join(project, '.gitignore'), '.automaker/\n');
      const ops: LegacyFsOps = {
        ...fs,
        renameSync: () => {
          throw errorWithCode('EACCES');
        },
      };

      migrateProjectDataDir(project, { ops, log: makeLog() });

      expect(fs.readFileSync(path.join(project, '.gitignore'), 'utf-8')).toBe('.automaker/\n');
    });
  });
});
