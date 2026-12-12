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

const logger = createLogger('IssueSourceImport');

export function useIssueSourceImport(projectPath: string | undefined) {
  const queryClient = useQueryClient();
  const importedProjectRef = useRef<string | null>(null);

  const importIssues = useCallback(async (): Promise<IssueImportResult | null> => {
    if (!projectPath) return null;
    try {
      const response = await getHttpApiClient().issueSources.importIssues(projectPath, 'jira');
      if (!response.success || !response.result) {
        throw new Error(response.error || 'Import failed');
      }
      const result = response.result;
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
