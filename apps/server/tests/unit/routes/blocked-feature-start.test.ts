import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Request, Response } from 'express';
import type { Feature } from '@instabuild/types';
import { createRunFeatureHandler } from '@/routes/auto-mode/routes/run-feature.js';
import { createResumeFeatureHandler } from '@/routes/auto-mode/routes/resume-feature.js';
import { createFollowUpFeatureHandler } from '@/routes/auto-mode/routes/follow-up-feature.js';
import { createUpdateHandler } from '@/routes/features/routes/update.js';
import { createBulkUpdateHandler } from '@/routes/features/routes/bulk-update.js';
import { createCreateHandler } from '@/routes/features/routes/create.js';
import { createMockExpressContext } from '../../utils/mocks.js';

const PROJECT = '/tmp/project';

function feature(id: string, extra: Partial<Feature> = {}): Feature {
  return {
    id,
    title: `Title ${id}`,
    description: `Desc ${id}`,
    status: 'backlog',
    ...extra,
  } as Feature;
}

describe('Blocked Features are refused by every start path', () => {
  let features: Feature[];
  let featureLoader: any;
  let autoModeService: any;
  let req: Request;
  let res: Response;

  beforeEach(() => {
    features = [
      feature('dep', { status: 'in_progress', title: 'Build the API' }),
      feature('blocked', { dependencies: ['dep'] }),
      feature('free', { dependencies: ['done-dep'] }),
      feature('done-dep', { status: 'done' }),
    ];
    featureLoader = {
      getAll: vi.fn(async () => features),
      get: vi.fn(async (_p: string, id: string) => features.find((f) => f.id === id) ?? null),
      update: vi.fn(async (_p: string, id: string, u: Partial<Feature>) => ({
        ...features.find((f) => f.id === id)!,
        ...u,
      })),
      create: vi.fn(async (_p: string, f: Partial<Feature>) => ({ id: 'new', ...f })),
    };
    autoModeService = {
      executeFeature: vi.fn(async () => undefined),
      resumeFeature: vi.fn(async () => undefined),
      followUpFeature: vi.fn(async () => undefined),
    };
    const ctx = createMockExpressContext();
    req = ctx.req;
    res = ctx.res;
  });

  function expectBlocked() {
    expect(res.status).toHaveBeenCalledWith(409);
    const body = (res.json as any).mock.calls[0][0];
    expect(body.success).toBe(false);
    expect(body.error).toContain('Build the API');
    expect(body.blockedBy).toEqual([{ id: 'dep', title: 'Build the API' }]);
  }

  it('run-feature rejects a Blocked Feature and starts an unblocked one', async () => {
    const handler = createRunFeatureHandler(autoModeService, featureLoader);
    req.body = { projectPath: PROJECT, featureId: 'blocked' };
    await handler(req, res);
    expectBlocked();
    expect(autoModeService.executeFeature).not.toHaveBeenCalled();

    const ctx = createMockExpressContext();
    ctx.req.body = { projectPath: PROJECT, featureId: 'free' };
    await handler(ctx.req, ctx.res);
    expect(autoModeService.executeFeature).toHaveBeenCalledTimes(1);
    expect(ctx.res.json).toHaveBeenCalledWith({ success: true });
  });

  it('resume-feature rejects a Blocked Feature and resumes an unblocked one', async () => {
    const handler = createResumeFeatureHandler(autoModeService, featureLoader);
    req.body = { projectPath: PROJECT, featureId: 'blocked' };
    await handler(req, res);
    expectBlocked();
    expect(autoModeService.resumeFeature).not.toHaveBeenCalled();

    const ctx = createMockExpressContext();
    ctx.req.body = { projectPath: PROJECT, featureId: 'free' };
    await handler(ctx.req, ctx.res);
    expect(autoModeService.resumeFeature).toHaveBeenCalledTimes(1);
  });

  it('follow-up-feature rejects a Blocked Feature and runs an unblocked one', async () => {
    const handler = createFollowUpFeatureHandler(autoModeService, featureLoader);
    req.body = { projectPath: PROJECT, featureId: 'blocked', prompt: 'go' };
    await handler(req, res);
    expectBlocked();
    expect(autoModeService.followUpFeature).not.toHaveBeenCalled();

    const ctx = createMockExpressContext();
    ctx.req.body = { projectPath: PROJECT, featureId: 'free', prompt: 'go' };
    await handler(ctx.req, ctx.res);
    expect(autoModeService.followUpFeature).toHaveBeenCalledTimes(1);
  });

  it('features/update refuses moving a Blocked Feature to in_progress', async () => {
    const handler = createUpdateHandler(featureLoader);
    req.body = { projectPath: PROJECT, featureId: 'blocked', updates: { status: 'in_progress' } };
    await handler(req, res);
    expectBlocked();
    expect(featureLoader.update).not.toHaveBeenCalled();

    const ctx = createMockExpressContext();
    ctx.req.body = { projectPath: PROJECT, featureId: 'free', updates: { status: 'in_progress' } };
    await handler(ctx.req, ctx.res);
    expect(featureLoader.update).toHaveBeenCalledTimes(1);
  });

  it('features/update still allows non-start edits on a Blocked Feature', async () => {
    const handler = createUpdateHandler(featureLoader);
    req.body = { projectPath: PROJECT, featureId: 'blocked', updates: { title: 'Renamed' } };
    await handler(req, res);
    expect(featureLoader.update).toHaveBeenCalledTimes(1);
  });

  it('features/bulk-update skips Blocked Features when moving to in_progress', async () => {
    const handler = createBulkUpdateHandler(featureLoader);
    req.body = {
      projectPath: PROJECT,
      featureIds: ['blocked', 'free'],
      updates: { status: 'in_progress' },
    };
    await handler(req, res);
    expect(featureLoader.update).toHaveBeenCalledTimes(1);
    expect(featureLoader.update.mock.calls[0][1]).toBe('free');
    const body = (res.json as any).mock.calls[0][0];
    expect(body.success).toBe(false);
    expect(body.results.find((r: any) => r.featureId === 'blocked').error).toContain(
      'Build the API'
    );
  });

  it('features/create refuses a Blocked Feature created straight into in_progress', async () => {
    const handler = createCreateHandler(featureLoader);
    req.body = {
      projectPath: PROJECT,
      feature: { status: 'in_progress', dependencies: ['dep'] },
    };
    await handler(req, res);
    expectBlocked();
    expect(featureLoader.create).not.toHaveBeenCalled();

    const ctx = createMockExpressContext();
    ctx.req.body = {
      projectPath: PROJECT,
      feature: { status: 'in_progress', dependencies: ['done-dep'] },
    };
    await handler(ctx.req, ctx.res);
    expect(featureLoader.create).toHaveBeenCalledTimes(1);
  });
});
