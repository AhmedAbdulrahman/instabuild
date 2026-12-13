import { describe, it, expect } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { STAGE_ALL_ARGS, STATUS_ARGS, isInstabuildPath } from '@/lib/commit-pathspec.js';

describe('commit pathspec', () => {
  it('recognises Instabuild data paths', () => {
    expect(isInstabuildPath('.instabuild/events/a.json')).toBe(true);
    expect(isInstabuildPath('./.instabuild')).toBe(true);
    expect(isInstabuildPath('src/.instabuild.ts')).toBe(false);
  });

  it('keeps .instabuild out of status and staging in a real repository', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pathspec-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
    try {
      git('init', '-q');
      fs.mkdirSync(path.join(dir, '.instabuild'));
      fs.writeFileSync(path.join(dir, '.instabuild', 'notifications.json'), '[]');
      expect(git(...STATUS_ARGS).trim()).toBe('');

      fs.writeFileSync(path.join(dir, 'a.ts'), 'x');
      expect(git(...STATUS_ARGS)).toContain('a.ts');
      git(...STAGE_ALL_ARGS);
      expect(git('diff', '--cached', '--name-only').trim()).toBe('a.ts');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
