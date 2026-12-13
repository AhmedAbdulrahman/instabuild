/**
 * Import the active sprint's Jira Issues as Features.
 *
 * Runs once when a Project is opened, and again whenever `importIssues` is
 * called (the board's Refresh button). The server makes imports idempotent,
 * so running this as often as needed never duplicates a Feature.
 */

import { useCallback, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { IssueImportResult } from '@instabuild/types';
import { createLogger } from '@instabuild/utils/logger';
import { getHttpApiClient } from '@/lib/http-api-client';
import { queryKeys } from '@/lib/query-keys';
import { isServerUnreachableError } from '@/lib/server-unreachable';

const logger = createLogger('IssueSourceImport');

/** Delays between attempts while the server is unreachable (it may still be starting) */
export const IMPORT_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000];

type ImportResponse = Awaited<
  ReturnType<ReturnType<typeof getHttpApiClient>['issueSources']['importIssues']>
>;

/**
 * Ask the server to import, retrying quietly while it is unreachable. A server that answers
 * (even with an error) ends the retries. Throws the last error when it never became reachable.
 */
export async function importWithRetry(
  run: () => Promise<ImportResponse>,
  delays: number[] = IMPORT_RETRY_DELAYS_MS,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
): Promise<ImportResponse> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (!isServerUnreachableError(error) || attempt >= delays.length) throw error;
      await sleep(delays[attempt]);
    }
  }
}

export function useIssueSourceImport(projectPath: string | undefined) {
  const queryClient = useQueryClient();
  const importedProjectRef = useRef<string | null>(null);

  const importIssues = useCallback(async (): Promise<IssueImportResult | null> => {
    if (!projectPath) return null;
    try {
      const response = await importWithRetry(() =>
        getHttpApiClient().issueSources.importIssues(projectPath, 'jira')
      );
      if (!response.success && response.code === 'not_configured') return null;
      if (!response.success || !response.result) {
        throw new Error(response.error || 'Import failed');
      }
      const result = response.result;
      // The server answers `skipped` when the Project has no Jira set up: nothing to say
      if (result.created.length > 0 || result.updated.length > 0) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.features.all(projectPath) });
      }
      if (result.created.length > 0) {
        const count = result.created.length;
        toast.success(`Imported ${count} ${count === 1 ? 'Issue' : 'Issues'} from Jira`);
      }
      return result;
    } catch (error) {
      logger.warn('Jira import failed:', error);
      // Still unreachable after the retries: the whole app is offline, which the app shows
      // elsewhere. An error toast about Jira would be wrong, most Projects do not use Jira.
      if (isServerUnreachableError(error)) return null;
      toast.error('Could not import Issues from Jira', {
        description: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }, [projectPath, queryClient]);

  // Import once each time a Project is opened
  useEffect(() => {
    if (!projectPath || importedProjectRef.current === projectPath) return;
    importedProjectRef.current = projectPath;
    void importIssues();
  }, [projectPath, importIssues]);

  return { importIssues };
}
