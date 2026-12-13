import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { getLegacyElectronUserDataPath } from '@/lib/legacy-user-data.js';

describe('getLegacyElectronUserDataPath', () => {
  it('macOS', () => {
    expect(getLegacyElectronUserDataPath('darwin', '/Users/u', {})).toBe(
      path.join('/Users/u', 'Library', 'Application Support', 'Automaker')
    );
  });
  it('Windows uses APPDATA, with a home fallback', () => {
    expect(getLegacyElectronUserDataPath('win32', 'C:\\Users\\u', { APPDATA: 'C:\\AD' })).toBe(
      path.join('C:\\AD', 'Automaker')
    );
    expect(getLegacyElectronUserDataPath('win32', '/h', {})).toBe(
      path.join('/h', 'AppData', 'Roaming', 'Automaker')
    );
  });
  it('Linux uses XDG_CONFIG_HOME, with a ~/.config fallback', () => {
    expect(getLegacyElectronUserDataPath('linux', '/home/u', { XDG_CONFIG_HOME: '/x' })).toBe(
      path.join('/x', 'Automaker')
    );
    expect(getLegacyElectronUserDataPath('linux', '/home/u', {})).toBe(
      path.join('/home/u', '.config', 'Automaker')
    );
  });
});
