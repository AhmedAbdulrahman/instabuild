// @ts-nocheck - badge component prop variations with conditional rendering
import { memo, useEffect, useMemo, useState } from 'react';
import { Feature, useAppStore } from '@/store/app-store';
import { cn } from '@/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  AlertCircle,
  AlertTriangle,
  Lock,
  Hand,
  Sparkles,
  SkipForward,
  FileCheck,
  PauseCircle,
  LogOut,
} from 'lucide-react';
import { getBlockingDependencies } from '@instabuild/dependency-resolver';
import { useShallow } from 'zustand/react/shallow';
import { usePipelineConfig } from '@/hooks/queries/use-pipeline';

/** Uniform badge style for all card badges */
const uniformBadgeClass =
  'inline-flex items-center justify-center w-6 h-6 rounded-md border-[1.5px]';

interface CardBadgesProps {
  feature: Feature;
}

/**
 * CardBadges - Shows error badges below the card header
 * Note: Merge conflict badge is aligned with the top badge row for visual consistency
 */
/**
 * How a Feature's last Run ended when it did not finish (ADR 0001). These Features sit in
 * the backlog lane, so the label makes it obvious they were started and did not complete.
 */
const RUN_OUTCOME_BADGES = {
  failed: {
    label: 'Failed',
    tooltip: 'The run ended without a trustworthy result. Partial work is kept in its worktree.',
    className:
      'bg-[var(--status-error-bg)] border-[var(--status-error)]/40 text-[var(--status-error)]',
    Icon: AlertCircle,
  },
  interrupted: {
    label: 'Interrupted',
    tooltip: 'The run was stopped from outside (by a person or a server restart).',
    className:
      'bg-[var(--status-warning-bg)] border-[var(--status-warning)]/40 text-[var(--status-warning)]',
    Icon: PauseCircle,
  },
} as const;

export const CardBadges = memo(function CardBadges({ feature }: CardBadgesProps) {
  const showMergeConflict = feature.status === 'conflicted';
  const mergeConflictOffsetClass = feature.priority ? 'left-9' : 'left-2';
  const runOutcome = RUN_OUTCOME_BADGES[feature.status as keyof typeof RUN_OUTCOME_BADGES];
  const syncError = feature.issueSync?.error;
  const leftSprint = feature.issueLeftSprint === true;
  if (!feature.error && !showMergeConflict && !runOutcome && !syncError && !leftSprint) {
    return null;
  }

  return (
    <>
      {/* Merge conflict badge */}
      {showMergeConflict && (
        <div className={cn('absolute top-2 z-10', mergeConflictOffsetClass)}>
          <Tooltip>
            <TooltipTrigger asChild>
              <div
                className={cn(
                  uniformBadgeClass,
                  'bg-[var(--status-warning-bg)] border-[var(--status-warning)]/40 text-[var(--status-warning)]'
                )}
                data-testid={`merge-conflict-badge-${feature.id}`}
              >
                <AlertTriangle className="w-3.5 h-3.5" />
              </div>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="text-xs max-w-[250px]">
              <p>Conflicted: the pull request cannot be merged until the conflict is resolved</p>
            </TooltipContent>
          </Tooltip>
        </div>
      )}

      {(runOutcome || feature.error || syncError || leftSprint) && (
        <div className="flex flex-wrap items-center gap-1.5 px-3 pt-1.5 min-h-[24px]">
          {/* Run outcome badge (Failed / Interrupted) */}
          {runOutcome && (
            <Tooltip>
              <TooltipTrigger asChild>
                <div
                  className={cn(
                    'inline-flex items-center gap-1 h-6 px-2 rounded-md border-[1.5px] text-[11px] font-medium',
                    runOutcome.className
                  )}
                  data-testid={`run-outcome-badge-${feature.id}`}
                >
                  <runOutcome.Icon className="w-3.5 h-3.5" />
                  {runOutcome.label}
                </div>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="text-xs max-w-[250px]">
                <p>{runOutcome.tooltip}</p>
              </TooltipContent>
            </Tooltip>
          )}

          {/* A Failed Feature shows its error right on the card */}
          {feature.status === 'failed' && feature.error && (
            <p
              className="basis-full text-[11px] leading-snug text-[var(--status-error)] line-clamp-3 break-words"
              data-testid={`failed-error-${feature.id}`}
            >
              {feature.error}
            </p>
          )}

          {/* Jira sync failed: the Run and PR are fine, only the Issue's status was not updated */}
          {syncError && (
            <Tooltip>
              <TooltipTrigger asChild>
                <div
                  className={cn(
                    'inline-flex items-center gap-1 h-6 px-2 rounded-md border-[1.5px] text-[11px] font-medium',
                    'bg-[var(--status-warning-bg)] border-[var(--status-warning)]/40 text-[var(--status-warning)]'
                  )}
                  data-testid={`jira-sync-error-badge-${feature.id}`}
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Jira sync
                </div>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="text-xs max-w-[280px]">
                <p>{syncError.message}</p>
              </TooltipContent>
            </Tooltip>
          )}

          {/* The Jira Issue is no longer in the active sprint; the Feature stays where it is */}
          {leftSprint && (
            <Tooltip>
              <TooltipTrigger asChild>
                <div
                  className={cn(
                    'inline-flex items-center gap-1 h-6 px-2 rounded-md border-[1.5px] text-[11px] font-medium',
                    'bg-[var(--status-warning-bg)] border-[var(--status-warning)]/40 text-[var(--status-warning)]'
                  )}
                  data-testid={`left-sprint-badge-${feature.id}`}
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Left sprint
                </div>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="text-xs max-w-[250px]">
                <p>
                  {feature.issueKey ? `${feature.issueKey} is` : 'The Jira Issue is'} no longer in
                  the active sprint. This Feature was kept as it is.
                </p>
              </TooltipContent>
            </Tooltip>
          )}

          {/* Error badge */}
          {feature.error && (
            <Tooltip>
              <TooltipTrigger asChild>
                <div
                  className={cn(
                    uniformBadgeClass,
                    'bg-[var(--status-error-bg)] border-[var(--status-error)]/40 text-[var(--status-error)]'
                  )}
                  data-testid={`error-badge-${feature.id}`}
                >
                  <AlertCircle className="w-3.5 h-3.5" />
                </div>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="text-xs max-w-[250px]">
                <p>{feature.error}</p>
              </TooltipContent>
            </Tooltip>
          )}
        </div>
      )}
    </>
  );
});

interface PriorityBadgesProps {
  feature: Feature;
  projectPath?: string;
}

export const PriorityBadges = memo(function PriorityBadges({
  feature,
  projectPath,
}: PriorityBadgesProps) {
  const { features } = useAppStore(
    useShallow((state) => ({
      features: state.features,
    }))
  );
  const [currentTime, setCurrentTime] = useState(() => Date.now());

  // Fetch pipeline config to check if there are pipelines to exclude
  const { data: pipelineConfig } = usePipelineConfig(projectPath);

  // Calculate blocking dependencies (if feature is in backlog and has incomplete dependencies)
  const blockingDependencies = useMemo(() => {
    if (feature.status !== 'backlog') {
      return [];
    }
    return getBlockingDependencies(feature, features);
  }, [feature, features]);

  const isJustFinished = useMemo(() => {
    if (!feature.justFinishedAt || feature.status !== 'needs_review' || feature.error) {
      return false;
    }
    const finishedTime = new Date(feature.justFinishedAt).getTime();
    const twoMinutes = 2 * 60 * 1000;
    return currentTime - finishedTime < twoMinutes;
  }, [feature.justFinishedAt, feature.status, feature.error, currentTime]);

  useEffect(() => {
    if (!feature.justFinishedAt || feature.status !== 'needs_review') {
      return;
    }

    const finishedTime = new Date(feature.justFinishedAt).getTime();
    const twoMinutes = 2 * 60 * 1000;
    const timeRemaining = twoMinutes - (currentTime - finishedTime);

    if (timeRemaining <= 0) {
      return;
    }

    const interval = setInterval(() => {
      setCurrentTime(Date.now());
    }, 1000);

    return () => {
      clearInterval(interval);
    };
  }, [feature.justFinishedAt, feature.status, currentTime]);

  const isBlocked =
    blockingDependencies.length > 0 && !feature.error && feature.status === 'backlog';
  const showManualVerification =
    feature.skipTests && !feature.error && feature.status === 'backlog';

  // Check if feature has excluded pipeline steps
  const excludedStepCount = feature.excludedPipelineSteps?.length || 0;
  const totalPipelineSteps = pipelineConfig?.steps?.length || 0;
  const hasPipelineExclusions =
    excludedStepCount > 0 && totalPipelineSteps > 0 && feature.status === 'backlog';
  const allPipelinesExcluded = hasPipelineExclusions && excludedStepCount >= totalPipelineSteps;

  const showPlanApproval = feature.planSpec?.status === 'generated';

  const showBadges =
    feature.priority ||
    showManualVerification ||
    isBlocked ||
    isJustFinished ||
    hasPipelineExclusions ||
    showPlanApproval;

  if (!showBadges) {
    return null;
  }

  return (
    <div className="absolute top-2 left-2 flex items-center gap-1">
      {/* Priority badge */}
      {feature.priority && (
        <Tooltip>
          <TooltipTrigger asChild>
            <div
              className={cn(
                uniformBadgeClass,
                feature.priority === 1 &&
                  'bg-[var(--status-error-bg)] border-[var(--status-error)]/40 text-[var(--status-error)]',
                feature.priority === 2 &&
                  'bg-[var(--status-warning-bg)] border-[var(--status-warning)]/40 text-[var(--status-warning)]',
                feature.priority === 3 &&
                  'bg-[var(--status-info-bg)] border-[var(--status-info)]/40 text-[var(--status-info)]'
              )}
              data-testid={`priority-badge-${feature.id}`}
            >
              <span className="font-bold text-xs">
                {feature.priority === 1 ? 'H' : feature.priority === 2 ? 'M' : 'L'}
              </span>
            </div>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="text-xs">
            <p>
              {feature.priority === 1
                ? 'High Priority'
                : feature.priority === 2
                  ? 'Medium Priority'
                  : 'Low Priority'}
            </p>
          </TooltipContent>
        </Tooltip>
      )}

      {/* Manual verification badge */}
      {showManualVerification && (
        <Tooltip>
          <TooltipTrigger asChild>
            <div
              className={cn(
                uniformBadgeClass,
                'bg-[var(--status-warning-bg)] border-[var(--status-warning)]/40 text-[var(--status-warning)]'
              )}
              data-testid={`skip-tests-badge-${feature.id}`}
            >
              <Hand className="w-3.5 h-3.5" />
            </div>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="text-xs">
            <p>Manual verification required</p>
          </TooltipContent>
        </Tooltip>
      )}

      {/* Blocked badge */}
      {isBlocked && (
        <Tooltip>
          <TooltipTrigger asChild>
            <div
              className={cn(
                uniformBadgeClass,
                'bg-orange-500/20 border-orange-500/50 text-orange-500'
              )}
              data-testid={`blocked-badge-${feature.id}`}
            >
              <Lock className="w-3.5 h-3.5" />
            </div>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="text-xs max-w-[250px]">
            <p className="font-medium mb-1">
              Blocked by {blockingDependencies.length} incomplete{' '}
              {blockingDependencies.length === 1 ? 'dependency' : 'dependencies'}
            </p>
            <p className="text-muted-foreground">
              {blockingDependencies
                .map((depId) => {
                  const dep = features.find((f) => f.id === depId);
                  return dep?.description || depId;
                })
                .join(', ')}
            </p>
          </TooltipContent>
        </Tooltip>
      )}

      {/* Just Finished badge */}
      {isJustFinished && (
        <Tooltip>
          <TooltipTrigger asChild>
            <div
              className={cn(
                uniformBadgeClass,
                'bg-[var(--status-success-bg)] border-[var(--status-success)]/40 text-[var(--status-success)] animate-pulse'
              )}
              data-testid={`just-finished-badge-${feature.id}`}
            >
              <Sparkles className="w-3.5 h-3.5" />
            </div>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="text-xs">
            <p>Agent just finished working on this feature</p>
          </TooltipContent>
        </Tooltip>
      )}

      {/* Plan approval badge */}
      {showPlanApproval && (
        <Tooltip>
          <TooltipTrigger asChild>
            <div
              className={cn(
                uniformBadgeClass,
                'bg-purple-500/20 border-purple-500/50 text-purple-500 animate-pulse'
              )}
              data-testid={`plan-approval-badge-${feature.id}`}
            >
              <FileCheck className="w-3.5 h-3.5" />
            </div>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="text-xs max-w-[250px]">
            <p>Plan ready for review - click or tap to approve</p>
          </TooltipContent>
        </Tooltip>
      )}

      {/* Pipeline exclusion badge */}
      {hasPipelineExclusions && (
        <Tooltip>
          <TooltipTrigger asChild>
            <div
              className={cn(
                uniformBadgeClass,
                allPipelinesExcluded
                  ? 'bg-violet-500/20 border-violet-500/50 text-violet-500'
                  : 'bg-violet-500/10 border-violet-500/30 text-violet-400'
              )}
              data-testid={`pipeline-exclusion-badge-${feature.id}`}
            >
              <SkipForward className="w-3.5 h-3.5" />
            </div>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="text-xs max-w-[250px]">
            <p className="font-medium mb-1">
              {allPipelinesExcluded
                ? 'All pipelines skipped'
                : `${excludedStepCount} of ${totalPipelineSteps} pipeline${totalPipelineSteps !== 1 ? 's' : ''} skipped`}
            </p>
            <p className="text-muted-foreground">
              {allPipelinesExcluded
                ? 'This feature will skip all custom pipeline steps'
                : 'Some custom pipeline steps will be skipped for this feature'}
            </p>
          </TooltipContent>
        </Tooltip>
      )}
    </div>
  );
});
