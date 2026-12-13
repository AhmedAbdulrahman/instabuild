/**
 * Features routes - HTTP API for feature management
 */

import { Router } from 'express';
import { FeatureLoader } from '../../services/feature-loader.js';
import type { SettingsService } from '../../services/settings-service.js';
import type { AutoModeServiceCompat } from '../../services/auto-mode/index.js';
import type { EventEmitter } from '../../lib/events.js';
import { validatePathParams } from '../../middleware/validate-paths.js';
import { createListHandler } from './routes/list.js';
import { createGetHandler } from './routes/get.js';
import { createCreateHandler } from './routes/create.js';
import { createUpdateHandler } from './routes/update.js';
import { createAcceptHandler } from './routes/accept.js';
import { createSyncPullRequestsHandler } from './routes/sync-pull-requests.js';
import { PullRequestMergeService } from '../../services/pull-request-merge-service.js';
import { createLogger } from '@instabuild/utils';
import type { Feature } from '@instabuild/types';
import { createBulkUpdateHandler } from './routes/bulk-update.js';
import { createBulkDeleteHandler } from './routes/bulk-delete.js';
import { createDeleteHandler } from './routes/delete.js';
import { createAgentOutputHandler, createRawOutputHandler } from './routes/agent-output.js';
import { createGenerateTitleHandler } from './routes/generate-title.js';
import { createExportHandler } from './routes/export.js';
import { createImportHandler, createConflictCheckHandler } from './routes/import.js';
import {
  createOrphanedListHandler,
  createOrphanedResolveHandler,
  createOrphanedBulkResolveHandler,
} from './routes/orphaned.js';

export function createFeaturesRoutes(
  featureLoader: FeatureLoader,
  settingsService?: SettingsService,
  events?: EventEmitter,
  autoModeService?: AutoModeServiceCompat
): Router {
  const router = Router();

  /** A Feature became Done: tell the board and keep the app spec in step */
  const onDone = async (projectPath: string, feature: Feature, message: string) => {
    events?.emit('feature:completed', {
      featureId: feature.id,
      featureName: feature.title,
      projectPath,
      passes: true,
      message,
      executionMode: 'manual',
    });
    try {
      await featureLoader.syncFeatureToAppSpec(projectPath, feature);
    } catch (error) {
      createLogger('features/merge').warn('Failed to sync feature to app_spec.txt:', error);
    }
  };

  const mergeService = new PullRequestMergeService({
    getAll: (projectPath) => featureLoader.getAll(projectPath),
    update: (projectPath, featureId, updates) =>
      featureLoader.update(projectPath, featureId, updates),
    onDone: (projectPath, feature) => onDone(projectPath, feature, 'Pull request merged'),
  });

  router.post(
    '/list',
    validatePathParams('projectPath'),
    createListHandler(featureLoader, autoModeService)
  );
  router.get(
    '/list',
    validatePathParams('projectPath'),
    createListHandler(featureLoader, autoModeService)
  );
  router.post('/get', validatePathParams('projectPath'), createGetHandler(featureLoader));
  router.post(
    '/create',
    validatePathParams('projectPath'),
    createCreateHandler(featureLoader, events)
  );
  router.post(
    '/update',
    validatePathParams('projectPath'),
    createUpdateHandler(featureLoader, events)
  );
  router.post(
    '/accept',
    validatePathParams('projectPath'),
    createAcceptHandler(featureLoader, mergeService, {
      onDone: (projectPath, feature) =>
        onDone(projectPath, feature, 'Accepted on the current branch'),
    })
  );
  router.post(
    '/sync-pull-requests',
    validatePathParams('projectPath'),
    createSyncPullRequestsHandler(mergeService)
  );
  router.post(
    '/bulk-update',
    validatePathParams('projectPath'),
    createBulkUpdateHandler(featureLoader)
  );
  router.post(
    '/bulk-delete',
    validatePathParams('projectPath'),
    createBulkDeleteHandler(featureLoader)
  );
  router.post('/delete', validatePathParams('projectPath'), createDeleteHandler(featureLoader));
  router.post('/agent-output', createAgentOutputHandler(featureLoader));
  router.post('/raw-output', createRawOutputHandler(featureLoader));
  router.post('/generate-title', createGenerateTitleHandler(settingsService));
  router.post('/export', validatePathParams('projectPath'), createExportHandler(featureLoader));
  router.post('/import', validatePathParams('projectPath'), createImportHandler(featureLoader));
  router.post(
    '/check-conflicts',
    validatePathParams('projectPath'),
    createConflictCheckHandler(featureLoader)
  );
  router.post(
    '/orphaned',
    validatePathParams('projectPath'),
    createOrphanedListHandler(featureLoader, autoModeService)
  );
  router.post(
    '/orphaned/resolve',
    validatePathParams('projectPath'),
    createOrphanedResolveHandler(featureLoader, autoModeService)
  );
  router.post(
    '/orphaned/bulk-resolve',
    validatePathParams('projectPath'),
    createOrphanedBulkResolveHandler(featureLoader)
  );

  return router;
}
