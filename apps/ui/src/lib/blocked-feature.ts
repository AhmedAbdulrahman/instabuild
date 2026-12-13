import type { Feature } from '@instabuild/types';
import { getBlockingDependencies } from '@instabuild/dependency-resolver';

export interface BlockedFeatureInfo {
  /** The Features that are not yet Done and block the start. */
  blockedBy: Feature[];
  /** Human-readable summary naming the blocking Features. */
  message: string;
}

function label(feature: Feature): string {
  const title = feature.title?.trim();
  if (title) return title;
  const description = (feature.description ?? '').trim();
  if (!description) return feature.id;
  return description.length > 40 ? `${description.slice(0, 37)}...` : description;
}

/**
 * Returns details when `feature` is Blocked (a dependency is not Done), else null.
 * A Blocked Feature can never be started early.
 */
export function getBlockedFeatureInfo(
  feature: Pick<Feature, 'id' | 'dependencies'>,
  allFeatures: Feature[]
): BlockedFeatureInfo | null {
  const ids = getBlockingDependencies(feature as Feature, allFeatures);
  if (ids.length === 0) return null;
  const blockedBy = ids
    .map((id) => allFeatures.find((f) => f.id === id))
    .filter((f): f is Feature => f !== undefined);
  const names = blockedBy.map((f) => `"${label(f)}"`).join(', ');
  return {
    blockedBy,
    message: `Blocked until these Features are Done: ${names}`,
  };
}
