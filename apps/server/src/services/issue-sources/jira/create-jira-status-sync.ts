/**
 * Wiring helpers for the Jira status sync (shared by the server entry and the auto-mode facade).
 */

import type { Feature } from '@instabuild/types';
import type { EventEmitter } from '../../../lib/events.js';
import type { FeatureLoader } from '../../feature-loader.js';
import type { SettingsService } from '../../settings-service.js';
import { JiraStatusSyncService } from './jira-status-sync-service.js';

/** Tell connected UIs a Feature changed so the board reloads it (shows or clears the sync error) */
export function featureChangedNotifier(events: EventEmitter) {
  return (projectPath: string, feature: Feature): void => {
    events.emit('auto-mode:event', {
      type: 'feature_status_changed',
      featureId: feature.id,
      projectPath,
      status: feature.status,
    });
  };
}

export function createJiraStatusSync(
  settingsService: SettingsService,
  featureLoader: FeatureLoader,
  events: EventEmitter
): JiraStatusSyncService {
  return new JiraStatusSyncService(settingsService, featureLoader, {
    onFeatureChanged: featureChangedNotifier(events),
  });
}
