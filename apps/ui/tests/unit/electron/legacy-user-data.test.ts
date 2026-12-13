import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolveUserDataDir,
  getLegacyUserDataPath,
  getUserDataPath,
} from '../../../src/electron/legacy-user-data';

describe('legacy userData migration', () => {
  let appData: string;
  let legacyDir: string;
  let newDir: string;
  const log = { info: vi.fn(), warn: vi.fn() };

  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };

  beforeEach(() => {
    appData = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-userdata-'));
    legacyDir = getLegacyUserDataPath(appData);
    newDir = getUserDataPath(appData);
    log.info.mockClear();
    log.warn.mockClear();
  });

  afterEach(() => {
    fs.rmSync(appData, { recursive: true, force: true });
  });

  it('uses Instabuild when neither folder exists', () => {
    expect(resolveUserDataDir(appData, { log })).toEqual({ dir: newDir, outcome: 'none' });
    expect(fs.existsSync(newDir)).toBe(false);
  });

  it('old only: copies settings, credentials, api key and sessions, leaves old untouched', () => {
    write(path.join(legacyDir, 'settings.json'), '{"a":1}');
    write(path.join(legacyDir, 'credentials.json'), '{"k":"v"}');
    write(path.join(legacyDir, '.api-key'), 'secret');
    write(path.join(legacyDir, '.sessions'), '[]');
    write(path.join(legacyDir, 'agent-sessions', 's1.json'), '{}');
    write(path.join(legacyDir, 'Cache', 'junk'), 'x');
    write(path.join(legacyDir, 'Local Storage', 'leveldb', '000003.log'), 'ls');

    const result = resolveUserDataDir(appData, { log });

    expect(result).toEqual({ dir: newDir, outcome: 'migrated' });
    expect(fs.readFileSync(path.join(newDir, 'settings.json'), 'utf8')).toBe('{"a":1}');
    expect(fs.readFileSync(path.join(newDir, '.api-key'), 'utf8')).toBe('secret');
    expect(fs.existsSync(path.join(newDir, 'agent-sessions', 's1.json'))).toBe(true);
    expect(fs.existsSync(path.join(newDir, 'Local Storage', 'leveldb', '000003.log'))).toBe(true);
    expect(fs.existsSync(path.join(newDir, 'Cache'))).toBe(false);
    // old folder untouched
    expect(fs.readFileSync(path.join(legacyDir, 'settings.json'), 'utf8')).toBe('{"a":1}');
    expect(fs.existsSync(path.join(legacyDir, 'Cache', 'junk'))).toBe(true);
    expect(log.info).toHaveBeenCalledTimes(1);

    // second launch: new folder now holds data, nothing happens
    expect(resolveUserDataDir(appData, { log }).outcome).toBe('current-only');
    expect(log.info).toHaveBeenCalledTimes(1);
  });

  it('old only, new is empty or holds only Chromium leftovers: migrates without overwriting', () => {
    write(path.join(legacyDir, 'settings.json'), 'old');
    write(path.join(newDir, 'Preferences'), 'chromium-new');
    write(path.join(legacyDir, 'Preferences'), 'chromium-old');

    expect(resolveUserDataDir(appData, { log }).outcome).toBe('migrated');
    expect(fs.readFileSync(path.join(newDir, 'settings.json'), 'utf8')).toBe('old');
    expect(fs.readFileSync(path.join(newDir, 'Preferences'), 'utf8')).toBe('chromium-new');
  });

  it('new only: uses it as is', () => {
    write(path.join(newDir, 'settings.json'), 'new');
    expect(resolveUserDataDir(appData, { log })).toEqual({ dir: newDir, outcome: 'current-only' });
    expect(log.info).not.toHaveBeenCalled();
  });

  it('both exist: uses the new one and leaves the old one untouched', () => {
    write(path.join(newDir, 'settings.json'), 'new');
    write(path.join(legacyDir, 'settings.json'), 'old');
    write(path.join(legacyDir, 'credentials.json'), 'old-creds');

    expect(resolveUserDataDir(appData, { log })).toEqual({ dir: newDir, outcome: 'current-only' });
    expect(fs.readFileSync(path.join(newDir, 'settings.json'), 'utf8')).toBe('new');
    expect(fs.existsSync(path.join(newDir, 'credentials.json'))).toBe(false);
    expect(fs.readFileSync(path.join(legacyDir, 'credentials.json'), 'utf8')).toBe('old-creds');
  });

  it('failure keeps the old folder in use, rolls back the partial copy and loses nothing', () => {
    write(path.join(legacyDir, 'settings.json'), 'old');
    write(path.join(legacyDir, 'credentials.json'), 'creds');
    let calls = 0;
    const ops = {
      ...fs,
      cpSync: ((src: string, dest: string, opts: fs.CopySyncOptions) => {
        if (++calls === 2) throw new Error('disk full');
        return fs.cpSync(src, dest, opts);
      }) as typeof fs.cpSync,
    };

    const result = resolveUserDataDir(appData, { ops, log });

    expect(result).toEqual({ dir: legacyDir, outcome: 'failed' });
    expect(fs.existsSync(newDir)).toBe(false);
    expect(fs.readFileSync(path.join(legacyDir, 'settings.json'), 'utf8')).toBe('old');
    expect(fs.readFileSync(path.join(legacyDir, 'credentials.json'), 'utf8')).toBe('creds');
    expect(log.warn).toHaveBeenCalledTimes(1);

    // a later launch retries and succeeds
    expect(resolveUserDataDir(appData, { log }).outcome).toBe('migrated');
  });

  it('failure when verification finds a truncated copy is rolled back', () => {
    write(path.join(legacyDir, 'settings.json'), 'old-content');
    const ops = {
      ...fs,
      cpSync: ((src: string, dest: string) => {
        fs.writeFileSync(dest, 'x');
      }) as typeof fs.cpSync,
    };

    expect(resolveUserDataDir(appData, { ops, log }).outcome).toBe('failed');
    expect(fs.existsSync(newDir)).toBe(false);
    expect(fs.readFileSync(path.join(legacyDir, 'settings.json'), 'utf8')).toBe('old-content');
  });
});
