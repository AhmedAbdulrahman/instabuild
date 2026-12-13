/**
 * A Blocked Feature (a dependency is not Done) can never be started early.
 * Every start action in useBoardActions must refuse it without calling the API,
 * while unblocked Features still start.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { Feature } from '@instabuild/types';

const runFeature = vi.fn();
const followUpFeature = vi.fn();
const resumeMutate = vi.fn();
const toastError = vi.fn();

vi.mock('sonner', () => ({
  toast: {
    error: (...args: unknown[]) => toastError(...args),
    warning: vi.fn(),
    info: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock('@/lib/electron', () => ({
  getElectronAPI: () => ({ autoMode: { runFeature, followUpFeature } }),
}));

vi.mock('@/hooks/mutations', () => ({
  useVerifyFeature: () => ({ mutate: vi.fn() }),
  useResumeFeature: () => ({ mutate: resumeMutate }),
}));

import { useBoardActions } from '../../../src/components/views/board-view/hooks/use-board-actions';
import { useAppStore } from '../../../src/store/app-store';

function feature(id: string, extra: Partial<Feature> = {}): Feature {
  return {
    id,
    title: `Feature ${id}`,
    category: 'test',
    description: `Description ${id}`,
    status: 'backlog',
    ...extra,
  } as Feature;
}

describe('useBoardActions: Blocked Features never start', () => {
  const persistFeatureUpdate = vi.fn(async () => undefined);
  let features: Feature[];

  function setup(overrides: Record<string, unknown> = {}) {
    return renderHook(() =>
      useBoardActions({
        currentProject: { path: '/p', id: 'p1' },
        features,
        runningAutoTasks: [],
        loadFeatures: vi.fn(async () => undefined),
        persistFeatureCreate: vi.fn(async () => undefined),
        persistFeatureUpdate,
        persistFeatureDelete: vi.fn(async () => undefined),
        saveCategory: vi.fn(async () => undefined),
        setEditingFeature: vi.fn(),
        setShowOutputModal: vi.fn(),
        setOutputFeature: vi.fn(),
        followUpFeature: null,
        followUpPrompt: '',
        followUpImagePaths: [],
        setFollowUpFeature: vi.fn(),
        setFollowUpPrompt: vi.fn(),
        setFollowUpImagePaths: vi.fn(),
        setFollowUpPreviewMap: vi.fn(),
        setShowFollowUpDialog: vi.fn(),
        inProgressFeaturesForShortcuts: [],
        outputFeature: null,
        projectPath: '/p',
        currentWorktreeBranch: null,
        stopFeature: vi.fn(async () => true),
        ...overrides,
      } as never)
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    runFeature.mockResolvedValue({ success: true });
    followUpFeature.mockResolvedValue({ success: true });
    features = [
      feature('dep', { title: 'Build the API', status: 'in_progress' }),
      feature('blocked', { dependencies: ['dep'] }),
      feature('free', { dependencies: ['done-dep'] }),
      feature('done-dep', { status: 'done' }),
    ];
    useAppStore.setState({ features, maxConcurrency: 3 } as never);
  });

  it('manual start refuses a Blocked Feature and names the blocker', async () => {
    const { result } = setup();
    let started = true;
    await act(async () => {
      started = await result.current.handleStartImplementation(features[1]);
    });
    expect(started).toBe(false);
    expect(runFeature).not.toHaveBeenCalled();
    expect(persistFeatureUpdate).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(
      'Feature is Blocked',
      expect.objectContaining({ description: expect.stringContaining('Build the API') })
    );
  });

  it('manual start still starts an unblocked Feature', async () => {
    const { result } = setup();
    let started = false;
    await act(async () => {
      started = await result.current.handleStartImplementation(features[2]);
    });
    expect(started).toBe(true);
    expect(runFeature).toHaveBeenCalledTimes(1);
  });

  it('start next skips Blocked Features and starts the first unblocked one', async () => {
    // The Blocked Feature has the best priority, but must be skipped.
    features = [
      features[0],
      { ...features[1], priority: 1 },
      { ...features[2], priority: 5 },
      features[3],
    ];
    const { result } = setup();
    await act(async () => {
      await result.current.handleStartNextFeatures();
    });
    expect(runFeature).toHaveBeenCalledTimes(1);
    expect(runFeature.mock.calls[0][1]).toBe('free');
  });

  it('start next starts nothing when every backlog Feature is Blocked', async () => {
    features = [features[0], features[1], features[3]];
    const { result } = setup();
    await act(async () => {
      await result.current.handleStartNextFeatures();
    });
    expect(runFeature).not.toHaveBeenCalled();
  });

  it('resume refuses a Blocked Feature', async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.handleResumeFeature(features[1]);
    });
    expect(resumeMutate).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.handleResumeFeature(features[2]);
    });
    expect(resumeMutate).toHaveBeenCalledTimes(1);
  });

  it('follow-up refuses a Blocked Feature', async () => {
    const { result } = setup({
      followUpFeature: feature('blocked', { dependencies: ['dep'], status: 'needs_review' }),
      followUpPrompt: 'continue',
    });
    await act(async () => {
      await result.current.handleSendFollowUp();
    });
    expect(followUpFeature).not.toHaveBeenCalled();
    expect(persistFeatureUpdate).not.toHaveBeenCalled();
  });

  it('move back to in progress refuses a Blocked Feature', async () => {
    const { result } = setup();
    act(() => {
      result.current.handleMoveBackToInProgress(features[1]);
    });
    expect(persistFeatureUpdate).not.toHaveBeenCalled();
  });
});
