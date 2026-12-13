import { describe, it, expect } from 'vitest';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import {
  getRunSandboxWritableRoots,
  isWriteAllowed,
  generateSeatbeltProfile,
  wrapCommandWithSandboxExec,
  checkRunSandboxSupport,
  assertRunSandboxSupported,
  SANDBOX_EXEC_PATH,
} from '../src/run-sandbox';

describe('run-sandbox.ts', () => {
  describe('getRunSandboxWritableRoots', () => {
    it('includes the worktree, extra roots, the temp dir and tool caches', () => {
      const roots = getRunSandboxWritableRoots('/wt/feature', ['/repo/.git'], {
        homedir: '/home/me',
        tmpdir: '/var/folders/xx/T',
      });
      expect(roots).toContain('/wt/feature');
      expect(roots).toContain('/repo/.git');
      expect(roots).toContain('/var/folders/xx/T');
      expect(roots).toContain('/home/me/.npm');
      expect(roots).toContain('/home/me/.cache');
      expect(roots).toContain('/home/me/.claude');
    });

    it('does not include the Project main copy or the home directory itself', () => {
      const roots = getRunSandboxWritableRoots('/wt/feature', [], { homedir: '/home/me' });
      expect(roots).not.toContain('/home/me');
      expect(roots).not.toContain('/repo');
    });
  });

  describe('isWriteAllowed', () => {
    const roots = ['/wt/feature', '/tmp'];

    it('allows paths inside a root, and the root itself', () => {
      expect(isWriteAllowed('/wt/feature/src/a.ts', roots)).toBe(true);
      expect(isWriteAllowed('/wt/feature', roots)).toBe(true);
      expect(isWriteAllowed('/tmp/x', roots)).toBe(true);
    });

    it('denies paths outside the roots, including lookalike siblings and traversal', () => {
      expect(isWriteAllowed('/etc/hosts', roots)).toBe(false);
      expect(isWriteAllowed('/wt/feature-other/a.ts', roots)).toBe(false);
      expect(isWriteAllowed('/wt/feature/../other/a.ts', roots)).toBe(false);
      expect(isWriteAllowed('relative/path', roots)).toBe(false);
    });

    it('denies a symlink inside the worktree that points outside it', () => {
      const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-test-')));
      const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-out-')));
      try {
        fs.symlinkSync(outside, path.join(dir, 'link'));
        expect(isWriteAllowed(path.join(dir, 'link', 'f.txt'), [dir])).toBe(false);
        expect(isWriteAllowed(path.join(dir, 'real', 'f.txt'), [dir])).toBe(true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });
  });

  describe('generateSeatbeltProfile', () => {
    it('denies writes by default and allows only the given roots', () => {
      const profile = generateSeatbeltProfile(['/wt/feature', '/tmp']);
      expect(profile).toContain('(version 1)');
      expect(profile).toContain('(allow default)');
      expect(profile).toContain('(deny file-write*)');
      expect(profile).toContain('(subpath "/wt/feature")');
      expect(profile).toContain('(subpath "/tmp")');
      expect(profile.indexOf('(deny file-write*)')).toBeLessThan(
        profile.indexOf('(allow file-write*')
      );
    });

    it('escapes quotes and backslashes in paths', () => {
      const profile = generateSeatbeltProfile(['/wt/a"b\\c']);
      expect(profile).toContain('(subpath "/wt/a\\"b\\\\c")');
    });
  });

  describe('wrapCommandWithSandboxExec', () => {
    it('runs the original command under sandbox-exec with the generated profile', () => {
      const wrapped = wrapCommandWithSandboxExec('gemini', ['--json'], {
        writableRoots: ['/wt/feature'],
      });
      expect(wrapped.command).toBe(SANDBOX_EXEC_PATH);
      expect(wrapped.args[0]).toBe('-p');
      expect(wrapped.args[1]).toContain('(subpath "/wt/feature")');
      expect(wrapped.args.slice(2)).toEqual(['gemini', '--json']);
    });
  });

  describe('checkRunSandboxSupport', () => {
    const has =
      (...cmds: string[]) =>
      (c: string) =>
        cmds.includes(c);

    it('supports Claude on macOS through the SDK sandbox', () => {
      expect(checkRunSandboxSupport('claude', { platform: 'darwin' })).toEqual({
        supported: true,
        mechanism: 'sdk-sandbox',
      });
    });

    it('needs bwrap and socat for Claude on Linux', () => {
      expect(
        checkRunSandboxSupport('claude', {
          platform: 'linux',
          commandExists: has('bwrap', 'socat'),
        })
      ).toEqual({ supported: true, mechanism: 'sdk-sandbox' });
      const missing = checkRunSandboxSupport('claude', {
        platform: 'linux',
        commandExists: has('bwrap'),
      });
      expect(missing.supported).toBe(false);
    });

    it('does not support Claude on Windows', () => {
      expect(checkRunSandboxSupport('claude', { platform: 'win32' }).supported).toBe(false);
    });

    it('wraps CLI providers with sandbox-exec on macOS only', () => {
      const exists = has(SANDBOX_EXEC_PATH);
      expect(
        checkRunSandboxSupport('gemini', { platform: 'darwin', commandExists: exists })
      ).toEqual({ supported: true, mechanism: 'sandbox-exec' });
      expect(
        checkRunSandboxSupport('gemini', { platform: 'linux', commandExists: exists }).supported
      ).toBe(false);
      expect(
        checkRunSandboxSupport('codex', { platform: 'darwin', commandExists: has() }).supported
      ).toBe(false);
    });

    it('does not support providers with no mechanism', () => {
      const result = checkRunSandboxSupport('copilot', { platform: 'darwin' });
      expect(result.supported).toBe(false);
      if (!result.supported) expect(result.reason).toMatch(/copilot/);
    });
  });

  describe('assertRunSandboxSupported', () => {
    it('throws a clear error instead of allowing an unsandboxed Run', () => {
      expect(() => assertRunSandboxSupported('copilot', { platform: 'darwin' })).toThrow(
        /Cannot start this Run/
      );
    });

    it('returns the mechanism when supported', () => {
      expect(assertRunSandboxSupported('claude', { platform: 'darwin' })).toBe('sdk-sandbox');
    });
  });
});
