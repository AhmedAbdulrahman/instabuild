import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readEnv, resetLegacyEnvWarnings } from '../src/legacy-env.js';

describe('readEnv', () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetLegacyEnvWarnings();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('reads the new name without warning', () => {
    expect(readEnv('INSTABUILD_X', { INSTABUILD_X: 'new' })).toBe('new');
    expect(warn).not.toHaveBeenCalled();
  });

  it('falls back to the old name and warns once, naming both', () => {
    const env = { AUTOMAKER_X: 'old' };
    expect(readEnv('INSTABUILD_X', env)).toBe('old');
    expect(readEnv('INSTABUILD_X', env)).toBe('old');
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain('AUTOMAKER_X');
    expect(message).toContain('INSTABUILD_X');
  });

  it('prefers the new name when both are set, without warning', () => {
    expect(readEnv('INSTABUILD_X', { INSTABUILD_X: 'new', AUTOMAKER_X: 'old' })).toBe('new');
    expect(warn).not.toHaveBeenCalled();
  });

  it('returns undefined when neither is set', () => {
    expect(readEnv('INSTABUILD_X', {})).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });
});
