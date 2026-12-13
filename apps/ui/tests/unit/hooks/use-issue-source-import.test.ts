import { describe, it, expect, vi } from 'vitest';
import { importWithRetry } from '../../../src/hooks/use-issue-source-import';
import { isServerUnreachableError } from '../../../src/lib/server-unreachable';

const ok = { success: true } as never;
const noSleep = () => Promise.resolve();

describe('isServerUnreachableError', () => {
  it('recognises a proxy 5xx and a network failure', () => {
    expect(isServerUnreachableError(new Error('HTTP 500: Internal Server Error'))).toBe(true);
    expect(isServerUnreachableError(new Error('HTTP 502: Bad Gateway'))).toBe(true);
    expect(isServerUnreachableError(new TypeError('Failed to fetch'))).toBe(true);
  });

  it('does not treat an error message from the server as unreachable', () => {
    expect(isServerUnreachableError(new Error('Jira rejected the credentials'))).toBe(false);
    expect(isServerUnreachableError(new Error('HTTP 404: Not Found'))).toBe(false);
  });
});

describe('importWithRetry', () => {
  it('retries while the server is unreachable, then succeeds', async () => {
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error('HTTP 502: Bad Gateway'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(ok);
    await expect(importWithRetry(run, [1, 1, 1], noSleep)).resolves.toBe(ok);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('gives up after the last delay and throws', async () => {
    const run = vi.fn().mockRejectedValue(new Error('HTTP 500: Internal Server Error'));
    await expect(importWithRetry(run, [1, 1], noSleep)).rejects.toThrow('HTTP 500');
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('does not retry an error the server returned', async () => {
    const run = vi.fn().mockRejectedValue(new Error('Jira rejected the credentials'));
    await expect(importWithRetry(run, [1, 1], noSleep)).rejects.toThrow('Jira rejected');
    expect(run).toHaveBeenCalledTimes(1);
  });
});
