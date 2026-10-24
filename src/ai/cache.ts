import { CACHE } from '../config/limits';
import { DEFAULT_EXPLICIT_CACHE_MIN_TOKENS } from '../config/models';
import { cachesRepo, settingsRepo } from '../db/repos';
import { sha256Hex } from '../lib/hash';
import { estimateTokens } from '../lib/tokens';
import type { AIProvider, Part } from './provider';

export interface ResolveCacheArgs {
  provider: AIProvider;
  projectId: string;
  model: string;
  system: string;
  stableParts: Part[];
  ttlSeconds?: number;
  now?: number;
  minTokensOverride?: number;
}

function parseServerMinTokens(message: string): number | undefined {
  const match = message.match(
    /(?:min(?:imum)?[_\s]+(?:total[_\s]+)?token(?:[_\s]+count)?|at\s+least)\s*(?:is|:|=)?\s*(\d{3,7})/i,
  );
  if (match?.[1]) {
    const val = parseInt(match[1], 10);
    if (Number.isFinite(val) && val > 0) return val;
  }
  return undefined;
}

function isMinTokenCacheError(err: unknown): boolean {
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? (err as { status?: number }).status
      : undefined;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    status === 400 ||
    /too.?small|min(?:imum)?.*token|cachedcontent.*token|total_token_count/i.test(msg)
  );
}

export function isCacheMissingOrExpiredError(err: unknown): boolean {
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? (err as { status?: number }).status
      : undefined;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    status === 404 ||
    /cachedcontent.*not.?found|cache.*expired|cached_content.*not.?found/i.test(msg)
  );
}

/**
 * Resolves a valid explicit cache handle from Dexie or creates a new one if:
 * 1. The provider implements `createCache`,
 * 2. The stable prefix token estimate meets the configured `explicitCacheMinTokens`
 *    and exceeds any previously learned per-model rejection threshold in Dexie.
 *
 * If `createCache` fails (including HTTP 400 minimum-token rejection), records the
 * learned minimum per model in Dexie (`cacheMinTokensByModel`) and returns `undefined`
 * so the caller transparently falls back to uncached requests (which still benefit from
 * implicit caching because stable prefix parts are ordered first).
 */
export async function resolveOrCreateExplicitCache(
  args: ResolveCacheArgs,
): Promise<string | undefined> {
  const now = args.now ?? Date.now();
  await cachesRepo.deleteExpired(now);

  if (!args.provider.createCache) {
    return undefined;
  }

  const serializedPrefix = JSON.stringify({
    system: args.system,
    parts: args.stableParts,
  });
  const prefixHash = await sha256Hex(serializedPrefix);

  const existing = await cachesRepo.findForProject(args.projectId, args.model, prefixHash, now);
  if (existing) {
    return existing.name;
  }

  const textForEstimate = [
    args.system,
    ...args.stableParts.map((p) => (p.kind === 'text' ? p.text : '')),
  ].join('\n');
  const estimatedPrefixTokens = estimateTokens(textForEstimate);

  const configuredMin =
    args.minTokensOverride ??
    (await settingsRepo.getOr('explicitCacheMinTokens', DEFAULT_EXPLICIT_CACHE_MIN_TOKENS));
  const learnedMap = await settingsRepo.getOr('cacheMinTokensByModel', {});
  const learnedModelMin = learnedMap[args.model] ?? 0;

  if (estimatedPrefixTokens < configuredMin || estimatedPrefixTokens <= learnedModelMin) {
    return undefined;
  }

  try {
    const ttlSeconds = args.ttlSeconds ?? CACHE.ttlSeconds;
    const created = await args.provider.createCache({
      model: args.model,
      system: args.system,
      parts: args.stableParts,
      ttlSeconds,
    });

    await cachesRepo.put({
      name: created.name,
      projectId: args.projectId,
      model: args.model,
      prefixHash,
      expiresAt: created.expiresAt,
    });

    return created.name;
  } catch (err: unknown) {
    if (isMinTokenCacheError(err)) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      const parsedServerMin = parseServerMinTokens(msg);
      // If server told us the exact minimum (e.g. 32768), store (parsedServerMin - 1) so < parsedServerMin skips;
      // otherwise remember that `estimatedPrefixTokens` was rejected for this model.
      const rejectedUpTo = parsedServerMin ? parsedServerMin - 1 : estimatedPrefixTokens;
      const updatedMap = {
        ...learnedMap,
        [args.model]: Math.max(learnedModelMin, rejectedUpTo),
      };
      await settingsRepo.set('cacheMinTokensByModel', updatedMap);
    }
    return undefined;
  }
}

export async function evictCacheHandle(name: string, provider?: AIProvider): Promise<void> {
  await cachesRepo.delete(name);
  if (provider?.deleteCache) {
    try {
      await provider.deleteCache(name);
    } catch {
      // Ignore remote deletion errors on already-missing caches
    }
  }
}

