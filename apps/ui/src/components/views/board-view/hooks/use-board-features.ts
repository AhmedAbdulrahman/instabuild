/**
 * Board Features Hook
 *
 * React Query-based hook for managing features on the board view.
 * Handles feature loading, categories, and auto-mode event notifications.
 */

import { useState, useCallback, useEffect } from 'react';
import { useQueryClient, useIsRestoring } from '@tanstack/react-query';
import { useAppStore } from '@/store/app-store';
import { getElectronAPI } from '@/lib/electron';
import { toast } from 'sonner';
import { createLogger } from '@instabuild/utils/logger';
import { useFeatures } from '@/hooks/queries';
import { queryKeys } from '@/lib/query-keys';

const logger = createLogger('BoardFeatures');

/** How often the board checks whether pull requests were merged */
const PULL_REQUEST_SYNC_INTERVAL_MS = 60_000;

interface UseBoardFeaturesProps {
  currentProject: { path: string; id: string } | null;
}

export function useBoardFeatures({ currentProject }: UseBoardFeaturesProps) {
  const queryClient = useQueryClient();
  const [persistedCategories, setPersistedCategories] = useState<string[]>([]);

  // Track whether React Query's IDB persistence layer is still restoring.
  // During the restore window (~100-500ms on mobile), queries report
  // isLoading=true because no data is in the cache yet. We suppress
  // the full-screen spinner during this period to avoid a visible flash
  // on PWA memory-eviction cold starts.
  const isRestoring = useIsRestoring();

  // Use React Query for features
  const { data: features = [], isLoading: isQueryLoading } = useFeatures(currentProject?.path);

  // Don't report loading while IDB cache restore is in progress —
  // features will appear momentarily once the restore completes.
  const isLoading = isQueryLoading && !isRestoring;

  // Load persisted categories from file
  const loadCategories = useCallback(async () => {
    if (!currentProject) return;

    try {
      const api = getElectronAPI();
      const result = await api.readFile(`${currentProject.path}/.instabuild/categories.json`);

      if (result.success && result.content) {
        const parsed = JSON.parse(result.content);
        if (Array.isArray(parsed)) {
          setPersistedCategories(parsed);
        }
      } else {
        setPersistedCategories([]);
      }
    } catch {
      setPersistedCategories([]);
    }
  }, [currentProject]);

  // Save a new category to the persisted categories file
  const saveCategory = useCallback(
    async (category: string) => {
      if (!currentProject || !category.trim()) return;

      try {
        const api = getElectronAPI();
        let categories: string[] = [...persistedCategories];

        if (!categories.includes(category)) {
          categories.push(category);
          categories.sort();

          await api.writeFile(
            `${currentProject.path}/.instabuild/categories.json`,
            JSON.stringify(categories, null, 2)
          );

          setPersistedCategories(categories);
        }
      } catch (error) {
        logger.error('Failed to save category:', error);
      }
    },
    [currentProject, persistedCategories]
  );

  // Subscribe to auto mode events for notifications (ding sound, toasts)
  // Note: Query invalidation is handled by useAutoModeQueryInvalidation in the root.
  // Note: removeRunningTask is handled by useAutoMode — do NOT duplicate it here,
  // as duplicate Zustand mutations cause re-render cascades (React error #185).
  useEffect(() => {
    const api = getElectronAPI();
    if (!api?.autoMode || !currentProject) return;

    const projectPath = currentProject.path;

    const unsubscribe = api.autoMode.onEvent((event) => {
      // Check if event is for the current project by matching projectPath
      const eventProjectPath = ('projectPath' in event && event.projectPath) as string | undefined;
      if (eventProjectPath && eventProjectPath !== projectPath) {
        return;
      }

      if (event.type === 'auto_mode_feature_complete') {
        // Play ding sound when feature is done (unless muted)
        const { muteDoneSound } = useAppStore.getState();
        if (!muteDoneSound) {
          const audio = new Audio('/sounds/ding.mp3');
          audio.play().catch((err) => logger.warn('Could not play ding sound:', err));
        }
      } else if (event.type === 'auto_mode_error') {
        // Show error toast (removeRunningTask is handled by useAutoMode, not here)
        const isAuthError =
          event.errorType === 'authentication' ||
          (event.error &&
            (event.error.includes('Authentication failed') ||
              event.error.includes('Invalid API key')));

        if (isAuthError) {
          toast.error('Authentication Failed', {
            description:
              "Your API key is invalid or expired. Please check Settings or run 'claude login' in terminal.",
            duration: 10000,
          });
        } else {
          toast.error('Agent encountered an error', {
            description: event.error || 'Check the logs for details',
          });
        }
      }
    });

    return unsubscribe;
  }, [currentProject]);

  // Interrupted Features are never resumed automatically: they wait for a person (ADR 0001).
  // What the board does check, on mount and every minute, is whether a Feature's pull request
  // was merged: that is what makes it Done (ADR 0004; Instabuild never merges itself).
  useEffect(() => {
    if (!currentProject) return;
    const projectPath = currentProject.path;
    let cancelled = false;

    const syncPullRequests = async () => {
      const api = getElectronAPI();
      if (!api.features?.syncPullRequests) return;
      try {
        const result = await api.features.syncPullRequests(projectPath);
        if (!cancelled && result.success && (result.features?.length ?? 0) > 0) {
          await queryClient.invalidateQueries({ queryKey: queryKeys.features.all(projectPath) });
        }
      } catch (error) {
        logger.warn('Failed to check pull requests:', error);
      }
    };

    void syncPullRequests();
    const interval = setInterval(() => void syncPullRequests(), PULL_REQUEST_SYNC_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [currentProject, queryClient]);

  // Load persisted categories on mount/project change
  useEffect(() => {
    loadCategories();
  }, [loadCategories]);

  // Clear categories when project changes
  useEffect(() => {
    setPersistedCategories([]);
  }, [currentProject?.path]);

  return {
    features,
    isLoading,
    persistedCategories,
    loadFeatures: async () => {
      await queryClient.invalidateQueries({
        queryKey: queryKeys.features.all(currentProject?.path ?? ''),
      });
    },
    loadCategories,
    saveCategory,
  };
}
