import { describe, it, expect } from 'vitest';
import { migrateFeatureStatus, migrateLegacyFeatureStatus } from '../../src/pipeline';

describe('migrateFeatureStatus', () => {
  it('renames waiting_approval to needs_review', () => {
    expect(migrateFeatureStatus('waiting_approval')).toBe('needs_review');
  });

  it('turns a stored ready status into backlog (Ready is worked out, never stored)', () => {
    expect(migrateFeatureStatus('ready')).toBe('backlog');
  });

  it('renames merge_conflict to conflicted', () => {
    expect(migrateFeatureStatus('merge_conflict')).toBe('conflicted');
  });

  it('renames completed to done', () => {
    expect(migrateFeatureStatus('completed')).toBe('done');
  });

  it.each([
    'backlog',
    'in_progress',
    'interrupted',
    'failed',
    'conflicted',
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

describe('migrateLegacyFeatureStatus: merge_conflict and archive', () => {
  it('renames merge_conflict to conflicted in place', () => {
    const feature = { id: 'f1', status: 'merge_conflict' };
    expect(migrateLegacyFeatureStatus(feature)).toBe(true);
    expect(feature.status).toBe('conflicted');
  });

  it('turns an old archived record (done, no archived flag) into Done + archived', () => {
    const feature: { id: string; status: string; archived?: boolean } = {
      id: 'f1',
      status: 'done',
    };
    expect(migrateLegacyFeatureStatus(feature)).toBe(true);
    expect(feature).toMatchObject({ status: 'done', archived: true });
  });

  it('treats the retired completed status the same way', () => {
    const feature: { id: string; status: string; archived?: boolean } = {
      id: 'f1',
      status: 'completed',
    };
    expect(migrateLegacyFeatureStatus(feature)).toBe(true);
    expect(feature).toMatchObject({ status: 'done', archived: true });
  });

  it('leaves a Done Feature that has an explicit archived flag alone', () => {
    const merged = { id: 'f1', status: 'done', archived: false };
    expect(migrateLegacyFeatureStatus(merged)).toBe(false);
    expect(merged.archived).toBe(false);
    const archived = { id: 'f2', status: 'done', archived: true };
    expect(migrateLegacyFeatureStatus(archived)).toBe(false);
  });

  it('does not archive Features in other states', () => {
    const feature: { id: string; status: string; archived?: boolean } = {
      id: 'f1',
      status: 'verified',
    };
    expect(migrateLegacyFeatureStatus(feature)).toBe(false);
    expect(feature.archived).toBeUndefined();
  });
});
