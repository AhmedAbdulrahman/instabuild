// @ts-nocheck - content section prop typing with feature data extraction
import { memo } from 'react';
import { Feature, useAppStore } from '@/store/app-store';
import { shouldShowBranchTag } from '../../utils/worktree-filter';
import { GitBranch, GitPullRequest, ExternalLink } from 'lucide-react';

interface CardContentSectionsProps {
  feature: Feature;
  useWorktrees: boolean;
}

export const CardContentSections = memo(function CardContentSections({
  feature,
  useWorktrees,
}: CardContentSectionsProps) {
  // In the main view every Feature is shown, so Features with their own Worktree get a branch tag
  const showBranchTag = useAppStore((state) => {
    const projectPath = state.currentProject?.path;
    if (!useWorktrees || !projectPath) return false;
    const isMain = (state.currentWorktreeByProject[projectPath]?.path ?? null) === null;
    const primaryBranch = (state.worktreesByProject[projectPath] ?? []).find(
      (w) => w.isMain
    )?.branch;
    return shouldShowBranchTag(feature, { isMain }, primaryBranch ?? null);
  });

  return (
    <>
      {/* Target Branch Display */}
      {showBranchTag && (
        <div className="mb-2 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
          <GitBranch className="w-3 h-3 shrink-0" />
          <span
            className="font-mono truncate"
            title={feature.branchName}
            data-testid={`branch-tag-${feature.id}`}
          >
            {feature.branchName}
          </span>
        </div>
      )}

      {/* PR URL Display */}
      {typeof feature.prUrl === 'string' &&
        /^https?:\/\//i.test(feature.prUrl) &&
        (() => {
          const prNumber = feature.prUrl.split('/').pop();
          return (
            <div className="mb-2">
              <a
                href={feature.prUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                className="inline-flex items-center gap-1.5 text-[11px] text-purple-500 hover:text-purple-400 transition-colors"
                title={feature.prUrl}
                data-testid={`pr-url-${feature.id}`}
              >
                <GitPullRequest className="w-3 h-3 shrink-0" />
                <span className="truncate max-w-[150px]">
                  {prNumber ? `Pull Request #${prNumber}` : 'Pull Request'}
                </span>
                <ExternalLink className="w-2.5 h-2.5 shrink-0" />
              </a>
            </div>
          );
        })()}
    </>
  );
});
