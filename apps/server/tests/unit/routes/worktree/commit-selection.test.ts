import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Request, Response } from 'express';
import { createCommitHandler } from '@/routes/worktree/routes/commit.js';

function mockRes() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: unknown) {
      res.body = body;
      return res;
    },
  };
  return res;
}

describe('commit route: what gets committed', () => {
  let dir: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-route-'));
    git('init', '-q');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.com');
    fs.writeFileSync(path.join(dir, 'README.md'), 'x');
    git('add', '-A');
    git('commit', '-q', '-m', 'init');
    fs.mkdirSync(path.join(dir, '.instabuild'));
    fs.writeFileSync(path.join(dir, '.instabuild', 'notifications.json'), '[]');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function commit(files?: string[]) {
    const res = mockRes();
    await createCommitHandler()(
      { body: { worktreePath: dir, message: 'chore: test', files } } as Request,
      res as unknown as Response
    );
    return res.body as { success: boolean; result: { committed: boolean } };
  }

  it('commits .instabuild files a person picked', async () => {
    const body = await commit(['.instabuild/notifications.json']);
    expect(body.result.committed).toBe(true);
    expect(git('show', '--name-only', '--format=', 'HEAD').trim()).toBe(
      '.instabuild/notifications.json'
    );
  });

  it('leaves .instabuild out when nothing was picked', async () => {
    fs.writeFileSync(path.join(dir, 'a.ts'), 'y');
    const body = await commit();
    expect(body.result.committed).toBe(true);
    expect(git('show', '--name-only', '--format=', 'HEAD').trim()).toBe('a.ts');
  });

  it('reports nothing to commit when only .instabuild changed and nothing was picked', async () => {
    const body = await commit();
    expect(body.result.committed).toBe(false);
  });
});
