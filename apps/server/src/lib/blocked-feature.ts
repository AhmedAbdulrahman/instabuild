/**
 * Blocked Feature guard.
 *
 * A Feature is Blocked while any of its dependencies is not Done, and there is no way
 * to start a Blocked Feature early. Every server path that starts a Run (or moves a
 * Feature into In Progress) calls this guard so that no client can bypass the rule.
 */

import type { Response } from 'express';
import type { Feature } from '@instabuild/types';
import { getBlockingDependencies } from '@instabuild/dependency-resolver';
import type { FeatureLoader } from '../services/feature-loader.js';

export interface BlockingFeature {
  id: string;
  title: string;
}

export interface BlockedFeatureInfo {
  featureId: string;
  blockedBy: BlockingFeature[];
  message: string;
}

function labelFor(feature: Feature): string {
  const title = feature.title?.trim();
  if (title) return title;
  const description = (feature.description ?? '').trim();
  if (!description) return feature.id;
  return description.length > 40 ? `${description.slice(0, 37)}...` : description;
}

/**
 * Returns details when `feature` is Blocked given all Features of its Project, else null.
 */
export function getBlockedInfo(
  feature: Pick<Feature, 'id' | 'dependencies'>,
  allFeatures: Feature[]
): BlockedFeatureInfo | null {
  const blockingIds = getBlockingDependencies(feature as Feature, allFeatures);
  if (blockingIds.length === 0) return null;

  const blockedBy = blockingIds.map((id) => {
    const dep = allFeatures.find((f) => f.id === id);
    return { id, title: dep ? labelFor(dep) : id };
  });
  const names = blockedBy.map((b) => `"${b.title}"`).join(', ');
  return {
    featureId: feature.id,
    blockedBy,
    message: `This Feature is Blocked and cannot be started until these Features are Done: ${names}`,
  };
}

/**
 * Loads the Feature's Project and returns Blocked details, or null when it may start.
 * A Feature that does not exist is not Blocked here (callers report it themselves).
 */
export async function findBlockedInfo(
  featureLoader: FeatureLoader,
  projectPath: string,
  featureId: string
): Promise<BlockedFeatureInfo | null> {
  const allFeatures = await featureLoader.getAll(projectPath);
  const feature = allFeatures.find((f) => f.id === featureId);
  if (!feature) return null;
  return getBlockedInfo(feature, allFeatures);
}

/**
 * Responds 409 when the Feature is Blocked. Returns true if it responded.
 */
export async function rejectIfBlocked(
  featureLoader: FeatureLoader,
  projectPath: string,
  featureId: string,
  res: Response
): Promise<boolean> {
  const info = await findBlockedInfo(featureLoader, projectPath, featureId);
  if (!info) return false;
  sendBlocked(res, info);
  return true;
}

export function sendBlocked(res: Response, info: BlockedFeatureInfo): void {
  res.status(409).json({
    success: false,
    error: info.message,
    code: 'FEATURE_BLOCKED',
    blockedBy: info.blockedBy,
  });
}

/** True when an update would move a Feature into In Progress (i.e. start it). */
export function startsRun(
  updates: Partial<Feature> | undefined,
  previousStatus: string | undefined
): boolean {
  return updates?.status === 'in_progress' && previousStatus !== 'in_progress';
}
