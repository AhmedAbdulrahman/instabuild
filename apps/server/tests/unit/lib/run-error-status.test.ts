import { describe, it, expect } from 'vitest';
import { resolveRunErrorStatus } from '@/lib/verification-result.js';

describe('resolveRunErrorStatus', () => {
  it('marks a Run that errored before its pipeline finished as failed', () => {
    expect(resolveRunErrorStatus(false)).toBe('failed');
  });

  it('sends a Run whose pipeline already finished to needs_review', () => {
    expect(resolveRunErrorStatus(true)).toBe('needs_review');
  });
});
