import { RETRY } from '../config/limits';
import { ProviderError, type ProviderErrorKind } from './provider';

const RETRYABLE_KINDS: ReadonlySet<ProviderErrorKind> = new Set([
  'rate_limit',
  'server',
  'network',
]);

export function isRetryableKind(kind: ProviderErrorKind): boolean {
  return RETRYABLE_KINDS.has(kind);
}

/**
 * Computes full-jitter exponential backoff:
 *   jitter = rng() * min(maxDelayMs, baseDelayMs * 2^attempt)
 * If `retryAfterMs` is provided, waits at least `retryAfterMs`.
 */
export function computeBackoffMs(
  attempt: number,
  options?: {
    rng?: () => number;
    retryAfterMs?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
  },
): number {
  const rng = options?.rng ?? Math.random;
  const baseDelayMs = options?.baseDelayMs ?? RETRY.baseDelayMs;
  const maxDelayMs = options?.maxDelayMs ?? RETRY.maxDelayMs;

  const cap = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
  const jittered = Math.floor(rng() * cap);
  const retryAfterMs = options?.retryAfterMs ?? 0;

  return Math.max(jittered, retryAfterMs);
}

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new ProviderError('aborted', 'Permintaan dibatalkan.'));
  }
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ProviderError('aborted', 'Permintaan dibatalkan.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface RetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  rng?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
  onRetry?: (info: { attempt: number; waitMs: number; error: ProviderError }) => void;
}

export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options?: RetryOptions,
): Promise<T> {
  const maxAttempts = options?.maxAttempts ?? RETRY.maxAttempts;
  const sleepFn = options?.sleep ?? defaultSleep;

  let attempt = 0;
  while (true) {
    if (options?.signal?.aborted) {
      throw new ProviderError('aborted', 'Permintaan dibatalkan.');
    }

    try {
      return await fn(attempt);
    } catch (rawErr: unknown) {
      const err =
        rawErr instanceof ProviderError
          ? rawErr
          : new ProviderError(
              'server',
              rawErr instanceof Error ? rawErr.message : String(rawErr),
            );

      const nextAttempt = attempt + 1;
      if (!isRetryableKind(err.kind) || nextAttempt >= maxAttempts) {
        throw err;
      }

      const waitMs = computeBackoffMs(attempt, {
        rng: options?.rng,
        retryAfterMs: err.retryAfterMs,
        baseDelayMs: options?.baseDelayMs,
        maxDelayMs: options?.maxDelayMs,
      });

      options?.onRetry?.({ attempt: nextAttempt, waitMs, error: err });
      await sleepFn(waitMs, options?.signal);
      attempt = nextAttempt;
    }
  }
}

