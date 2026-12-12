import { describe, it, expect } from 'vitest';
import { migrateFeatureStatus, migrateLegacyFeatureStatus } from '../../src/pipeline';

describe('migrateFeatureStatus', () => {
  it('renames waiting_approval to needs_review', () => {
    expect(migrateFeatureStatus('waiting_approval')).toBe('needs_review');
  });

  it('renames completed to done', () => {
    expect(migrateFeatureStatus('completed')).toBe('done');
  });

  it.each([
    'backlog',
    'ready',
    'in_progress',
    'interrupted',
    'failed',
    'merge_conflict',
    'needs_review',
    'verified',
    'done',
    'pipeline_step_1',
  ])('leaves current status %s unchanged', (status) => {
    expect(migrateFeatureStatus(status)).toBe(status);
  });

  it('passes through undefined', () => {
    expect(migrateFeatureStatus(undefined)).toBeUndefined();
  });
});

describe('migrateLegacyFeatureStatus', () => {
  it('rewrites a legacy status in place and reports the change', () => {
    const feature = { id: 'f1', status: 'waiting_approval' };
    expect(migrateLegacyFeatureStatus(feature)).toBe(true);
    expect(feature.status).toBe('needs_review');
  });

  it('reports no change for a current status', () => {
    const feature = { id: 'f1', status: 'verified' };
    expect(migrateLegacyFeatureStatus(feature)).toBe(false);
    expect(feature.status).toBe('verified');
  });

  it('handles features without a status', () => {
    const feature: { id: string; status?: string } = { id: 'f1' };
    expect(migrateLegacyFeatureStatus(feature)).toBe(false);
    expect(feature.status).toBeUndefined();
  });
});
