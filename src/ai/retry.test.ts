import { describe, expect, it, vi } from 'vitest';
import { ProviderError, type ProviderErrorKind } from './provider';
import { computeBackoffMs, withRetry } from './retry';

describe('retry & full-jitter backoff', () => {
  it('computes full-jitter backoff within [0, min(60s, 2s * 2^attempt)]', () => {
    expect(computeBackoffMs(0, { rng: () => 0 })).toBe(0);
    expect(computeBackoffMs(0, { rng: () => 0.999999 })).toBeLessThan(2_000);
    expect(computeBackoffMs(2, { rng: () => 0.5 })).toBe(4_000); // 0.5 * (2000 * 4)
    // Attempt 10 caps at 60_000ms
    expect(computeBackoffMs(10, { rng: () => 0.999999 })).toBeLessThan(60_000);
    expect(computeBackoffMs(10, { rng: () => 0.5 })).toBe(30_000);
  });

  it('honors retryAfterMs when it exceeds the jittered backoff (using fake timers)', async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const waits: number[] = [];

      const promise = withRetry(
        async () => {
          calls += 1;
          if (calls === 1) {
            throw new ProviderError('rate_limit', '429 Too Many Requests', 429, 15_000);
          }
          return 'ok';
        },
        {
          rng: () => 0.1, // Jitter alone would be 0.1 * 2000 = 200ms
          onRetry: ({ waitMs }) => {
            waits.push(waitMs);
          },
        },
      );

      // Should not resolve after 14 seconds
      await vi.advanceTimersByTimeAsync(14_000);
      expect(calls).toBe(1);

      // Resolves once 15_000ms has elapsed
      await vi.advanceTimersByTimeAsync(1_000);
      const res = await promise;
      expect(res).toBe('ok');
      expect(calls).toBe(2);
      expect(waits).toEqual([15_000]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each<ProviderErrorKind>([
    'auth',
    'quota',
    'blocked',
    'truncated',
    'invalid_output',
    'aborted',
  ])('never retries non-retryable error kind "%s"', async (kind) => {
    let calls = 0;
    const sleep = vi.fn(async () => {});

    await expect(
      withRetry(
        async () => {
          calls += 1;
          throw new ProviderError(kind, `Fatal ${kind}`);
        },
        { sleep },
      ),
    ).rejects.toMatchObject({ kind });

    expect(calls).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('stops after max 6 attempts for retryable errors', async () => {
    let calls = 0;
    const waits: number[] = [];

    await expect(
      withRetry(
        async () => {
          calls += 1;
          throw new ProviderError('server', '503 Service Unavailable', 503);
        },
        {
          rng: () => 0.5,
          sleep: async (ms) => {
            waits.push(ms);
          },
        },
      ),
    ).rejects.toMatchObject({ kind: 'server' });

    expect(calls).toBe(6);
    expect(waits).toHaveLength(5);
  });
});

