import { describe, it, expect, vi } from 'vitest';
import type { Feature } from '@instabuild/types';
import {
  PullRequestMergeService,
  isConfirmedForDone,
  planAfterPullRequestState,
} from '@/services/pull-request-merge-service.js';

const NOW = '2026-01-01T00:00:00.000Z';

function feature(id: string, extra: Partial<Feature> = {}): Feature {
  return {
    id,
    category: 'c',
    description: `Feature ${id}`,
    status: 'verified',
    pullRequest: { url: `https://github.com/o/r/pull/${id}`, number: 1, at: NOW },
    ...extra,
  } as Feature;
}

describe('isConfirmedForDone', () => {
  it('counts Verified and accepted Needs Review, nothing else', () => {
    expect(isConfirmedForDone({ status: 'verified' })).toBe(true);
    expect(isConfirmedForDone({ status: 'needs_review', accepted: true })).toBe(true);
    expect(isConfirmedForDone({ status: 'needs_review' })).toBe(false);
    expect(isConfirmedForDone({ status: 'conflicted' })).toBe(false);
  });
});

describe('planAfterPullRequestState', () => {
  it('moves a Verified Feature to Done (not archived) when its pull request merged', () => {
    const plan = planAfterPullRequestState(
      feature('a'),
      { state: 'merged', mergedAt: '2026-01-02T00:00:00Z' },
      NOW
    );
    expect(plan).toMatchObject({
      status: 'done',
      archived: false,
      pullRequest: { state: 'merged', mergedAt: '2026-01-02T00:00:00Z' },
    });
  });

  it('moves an accepted Needs Review Feature to Done when merged', () => {
    const plan = planAfterPullRequestState(
      feature('a', { status: 'needs_review', accepted: true }),
      { state: 'merged' },
      NOW
    );
    expect(plan?.status).toBe('done');
  });

  it('records a merge but keeps an unaccepted Needs Review Feature in Needs Review', () => {
    const plan = planAfterPullRequestState(
      feature('a', { status: 'needs_review' }),
      { state: 'merged' },
      NOW
    );
    expect(plan?.status).toBeUndefined();
    expect(plan?.pullRequest?.state).toBe('merged');
  });

  it('never sets Done while the pull request is open or closed', () => {
    expect(planAfterPullRequestState(feature('a'), { state: 'open' }, NOW)?.status).toBeUndefined();
    expect(
      planAfterPullRequestState(feature('a'), { state: 'closed' }, NOW)?.status
    ).toBeUndefined();
  });

  it('changes nothing when the state is unchanged', () => {
    const f = feature('a');
    f.pullRequest = { ...f.pullRequest!, state: 'open' };
    expect(planAfterPullRequestState(f, { state: 'open' }, NOW)).toBeNull();
  });

  it('keeps an existing archived flag', () => {
    const plan = planAfterPullRequestState(
      feature('a', { archived: true }),
      { state: 'merged' },
      NOW
    );
    expect(plan?.archived).toBe(true);
  });
});

describe('PullRequestMergeService.sync', () => {
  function setup(features: Feature[], getState: (cwd: string, url: string) => Promise<any>) {
    const update = vi.fn(async (_p: string, id: string, updates: Partial<Feature>) => ({
      ...features.find((f) => f.id === id)!,
      ...updates,
    }));
    const onDone = vi.fn();
    const service = new PullRequestMergeService({
      getAll: async () => features,
      update,
      getState,
      onDone,
      now: () => NOW,
    });
    return { service, update, onDone };
  }

  it('marks a merged Verified Feature Done and reports it', async () => {
    const { service, update, onDone } = setup([feature('a')], async () => ({ state: 'merged' }));
    const changed = await service.sync('/p');
    expect(changed.map((f) => f.status)).toEqual(['done']);
    expect(update).toHaveBeenCalledWith(
      '/p',
      'a',
      expect.objectContaining({ status: 'done', archived: false })
    );
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('leaves Features alone while their pull request is still open', async () => {
    const { service, update } = setup([feature('a')], async () => ({ state: 'open' }));
    await service.sync('/p');
    expect(update).not.toHaveBeenCalledWith('/p', 'a', expect.objectContaining({ status: 'done' }));
  });

  it('skips Features with no pull request and Features already Done', async () => {
    const getState = vi.fn(async () => ({ state: 'merged' }));
    const { service, update } = setup(
      [feature('a', { pullRequest: undefined }), feature('b', { status: 'done', archived: false })],
      getState
    );
    await service.sync('/p');
    expect(getState).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('only checks the requested Features', async () => {
    const getState = vi.fn(async () => ({ state: 'merged' }));
    const { service } = setup([feature('a'), feature('b')], getState);
    await service.sync('/p', ['b']);
    expect(getState).toHaveBeenCalledTimes(1);
  });

  it('keeps going when one pull request cannot be read', async () => {
    const getState = vi
      .fn()
      .mockRejectedValueOnce(new Error('gh failed'))
      .mockResolvedValueOnce({ state: 'merged' });
    const { service } = setup([feature('a'), feature('b')], getState);
    const changed = await service.sync('/p');
    expect(changed.map((f) => f.id)).toEqual(['b']);
  });
});
