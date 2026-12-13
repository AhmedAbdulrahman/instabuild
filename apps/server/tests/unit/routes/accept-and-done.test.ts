import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Feature } from '@instabuild/types';
import { createAcceptHandler } from '@/routes/features/routes/accept.js';
import { createUpdateHandler } from '@/routes/features/routes/update.js';
import { createBulkUpdateHandler } from '@/routes/features/routes/bulk-update.js';
import { createVerifyFeatureHandler } from '@/routes/auto-mode/routes/verify-feature.js';
import { PullRequestMergeService } from '@/services/pull-request-merge-service.js';
import { createMockExpressContext } from '../../utils/mocks.js';

const PROJECT = '/tmp/project';

function feature(id: string, extra: Partial<Feature> = {}): Feature {
  return {
    id,
    category: 'c',
    description: `Feature ${id}`,
    status: 'backlog',
    ...extra,
  } as Feature;
}

describe('accept, verify and Done are separate (ADR 0001, ADR 0004)', () => {
  let features: Feature[];
  let featureLoader: any;
  let hostState: { state: 'open' | 'merged' | 'closed' };
  let mergeService: PullRequestMergeService;

  beforeEach(() => {
    hostState = { state: 'open' };
    features = [
      feature('review', {
        status: 'needs_review',
        pullRequest: { url: 'https://github.com/o/r/pull/1', at: 'x' },
      }),
      feature('verified', {
        status: 'verified',
        pullRequest: { url: 'https://github.com/o/r/pull/2', at: 'x' },
      }),
      feature('backlog'),
    ];
    featureLoader = {
      getAll: vi.fn(async () => features),
      get: vi.fn(async (_p: string, id: string) => features.find((f) => f.id === id) ?? null),
      update: vi.fn(async (_p: string, id: string, u: Partial<Feature>) => {
        const index = features.findIndex((f) => f.id === id);
        features[index] = { ...features[index], ...u } as Feature;
        return features[index];
      }),
    };
    mergeService = new PullRequestMergeService({
      getAll: featureLoader.getAll,
      update: featureLoader.update,
      getState: async () => hostState,
    });
  });

  describe('POST /features/accept', () => {
    it('marks a Needs Review Feature accepted without making it Verified or Done', async () => {
      const { req, res } = createMockExpressContext();
      req.body = { projectPath: PROJECT, featureId: 'review' };
      await createAcceptHandler(featureLoader, mergeService)(req, res);

      const body = (res.json as any).mock.calls[0][0];
      expect(body.success).toBe(true);
      expect(body.done).toBe(false);
      expect(features.find((f) => f.id === 'review')).toMatchObject({
        status: 'needs_review',
        accepted: true,
      });
    });

    it('moves the accepted Feature to Done at once when its pull request is already merged', async () => {
      hostState = { state: 'merged' };
      const { req, res } = createMockExpressContext();
      req.body = { projectPath: PROJECT, featureId: 'review' };
      await createAcceptHandler(featureLoader, mergeService)(req, res);

      expect((res.json as any).mock.calls[0][0].done).toBe(true);
      expect(features.find((f) => f.id === 'review')).toMatchObject({
        status: 'done',
        archived: false,
      });
    });

    it('makes a Feature that ran on the current branch Done when accepted', async () => {
      features.push(feature('current', { status: 'needs_review' }));
      features.push(feature('on-main', { status: 'needs_review', branchName: 'main' }));
      features.push(feature('on-head', { status: 'needs_review', branchName: 'trunk' }));
      const onDone = vi.fn();
      for (const id of ['current', 'on-main', 'on-head']) {
        const { req, res } = createMockExpressContext();
        req.body = { projectPath: PROJECT, featureId: id };
        await createAcceptHandler(featureLoader, mergeService, {
          onDone,
          getProjectBranch: async () => 'trunk',
        })(req, res);
        expect((res.json as any).mock.calls[0][0].done).toBe(true);
        expect(features.find((f) => f.id === id)).toMatchObject({
          status: 'done',
          accepted: true,
          archived: false,
        });
      }
      expect(onDone).toHaveBeenCalledTimes(3);
    });

    it('still waits for the pull request of a Feature with its own branch', async () => {
      features.push(feature('own', { status: 'needs_review', branchName: 'feature/own' }));
      const { req, res } = createMockExpressContext();
      req.body = { projectPath: PROJECT, featureId: 'own' };
      await createAcceptHandler(featureLoader, mergeService, {
        getProjectBranch: async () => 'main',
      })(req, res);
      expect((res.json as any).mock.calls[0][0].done).toBe(false);
      expect(features.find((f) => f.id === 'own')).toMatchObject({
        status: 'needs_review',
        accepted: true,
      });
    });

    it('refuses a Feature that is not in Needs Review', async () => {
      const { req, res } = createMockExpressContext();
      req.body = { projectPath: PROJECT, featureId: 'verified' };
      await createAcceptHandler(featureLoader, mergeService)(req, res);
      expect(res.status).toHaveBeenCalledWith(409);
      expect(features.find((f) => f.id === 'verified')?.accepted).toBeUndefined();
    });
  });

  describe('POST /auto-mode/verify-feature', () => {
    it('refuses to verify a Needs Review Feature', async () => {
      const autoModeService: any = { verifyFeature: vi.fn(async () => true) };
      const { req, res } = createMockExpressContext();
      req.body = { projectPath: PROJECT, featureId: 'review' };
      await createVerifyFeatureHandler(autoModeService, featureLoader)(req, res);

      expect(res.status).toHaveBeenCalledWith(409);
      expect((res.json as any).mock.calls[0][0].code).toBe('NEEDS_REVIEW_NOT_VERIFIABLE');
      expect(autoModeService.verifyFeature).not.toHaveBeenCalled();
    });

    it('still runs automated verification for other Features', async () => {
      const autoModeService: any = { verifyFeature: vi.fn(async () => true) };
      const { req, res } = createMockExpressContext();
      req.body = { projectPath: PROJECT, featureId: 'backlog' };
      await createVerifyFeatureHandler(autoModeService, featureLoader)(req, res);

      expect(autoModeService.verifyFeature).toHaveBeenCalledWith(PROJECT, 'backlog');
      expect(res.json).toHaveBeenCalledWith({ success: true, passes: true });
    });
  });

  describe('generic updates', () => {
    it('refuses needs_review to verified', async () => {
      const { req, res } = createMockExpressContext();
      req.body = { projectPath: PROJECT, featureId: 'review', updates: { status: 'verified' } };
      await createUpdateHandler(featureLoader)(req, res);
      expect(res.status).toHaveBeenCalledWith(409);
      expect(featureLoader.update).not.toHaveBeenCalled();
    });

    it('refuses to set Done by hand', async () => {
      const { req, res } = createMockExpressContext();
      req.body = { projectPath: PROJECT, featureId: 'verified', updates: { status: 'done' } };
      await createUpdateHandler(featureLoader)(req, res);
      expect(res.status).toHaveBeenCalledWith(409);
      expect((res.json as any).mock.calls[0][0].code).toBe('DONE_REQUIRES_MERGE');
      expect(featureLoader.update).not.toHaveBeenCalled();
    });

    it('archives a Verified Feature without changing its state, and restores it the same way', async () => {
      const archive = createMockExpressContext();
      archive.req.body = {
        projectPath: PROJECT,
        featureId: 'verified',
        updates: { archived: true },
      };
      await createUpdateHandler(featureLoader)(archive.req, archive.res);
      expect(features.find((f) => f.id === 'verified')).toMatchObject({
        status: 'verified',
        archived: true,
      });

      const restore = createMockExpressContext();
      restore.req.body = {
        projectPath: PROJECT,
        featureId: 'verified',
        updates: { archived: false },
      };
      await createUpdateHandler(featureLoader)(restore.req, restore.res);
      expect(features.find((f) => f.id === 'verified')).toMatchObject({
        status: 'verified',
        archived: false,
      });
    });

    it('bulk update refuses Done and skips needs_review to verified', async () => {
      const done = createMockExpressContext();
      done.req.body = {
        projectPath: PROJECT,
        featureIds: ['verified'],
        updates: { status: 'done' },
      };
      await createBulkUpdateHandler(featureLoader)(done.req, done.res);
      expect(done.res.status).toHaveBeenCalledWith(409);

      const verify = createMockExpressContext();
      verify.req.body = {
        projectPath: PROJECT,
        featureIds: ['review'],
        updates: { status: 'verified' },
      };
      await createBulkUpdateHandler(featureLoader)(verify.req, verify.res);
      const body = (verify.res.json as any).mock.calls[0][0];
      expect(body.failedCount).toBe(1);
      expect(features.find((f) => f.id === 'review')?.status).toBe('needs_review');
    });
  });
});
