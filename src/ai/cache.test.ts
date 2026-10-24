import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/db';
import { cachesRepo, settingsRepo } from '../db/repos';
import { resolveOrCreateExplicitCache } from './cache';
import { FakeProvider } from './fake';
import { ProviderError } from './provider';

describe('explicit cache manager & 400 minimum-token fallback', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
  });

  const makeLargeText = (words: number) =>
    Array.from({ length: words }, (_, i) => `kata${i}`).join(' ');

  it('creates an explicit cache when prefix meets threshold and reuses it on next call', async () => {
    const provider = new FakeProvider();
    const system = 'System prompt';
    const stableParts = [{ kind: 'text' as const, text: makeLargeText(3_000) }]; // ~4,800 tokens

    const handle1 = await resolveOrCreateExplicitCache({
      provider,
      projectId: 'p1',
      model: 'gemini-2.5-pro',
      system,
      stableParts,
      minTokensOverride: 4_000,
    });

    expect(handle1).toBe('cachedContents/fake-cache-1');
    expect(provider.callCount('createCache')).toBe(1);

    const handle2 = await resolveOrCreateExplicitCache({
      provider,
      projectId: 'p1',
      model: 'gemini-2.5-pro',
      system,
      stableParts,
      minTokensOverride: 4_000,
    });

    expect(handle2).toBe(handle1);
    expect(provider.callCount('createCache')).toBe(1);
  });

  it('catches HTTP 400 minimum-token rejection, remembers per model in Dexie, and falls back without cache', async () => {
    const provider = new FakeProvider();
    provider.enqueueError(
      new ProviderError(
        'invalid_output',
        'CachedContent total_token_count is too small; minimum token count is 32768',
        400,
      ),
    );

    const system = 'System prompt';
    const stableParts = [{ kind: 'text' as const, text: makeLargeText(3_500) }]; // ~5,600 tokens

    const handle1 = await resolveOrCreateExplicitCache({
      provider,
      projectId: 'p1',
      model: 'gemini-2.5-pro',
      system,
      stableParts,
      minTokensOverride: 4_096,
    });

    expect(handle1).toBeUndefined();
    expect(provider.callCount('createCache')).toBe(1);

    // Learned threshold per model is persisted in Dexie settings
    const learnedMap = await settingsRepo.getOr('cacheMinTokensByModel', {});
    expect(learnedMap['gemini-2.5-pro']).toBe(32767);

    // A second call for the same model with ~6,000 tokens skips createCache immediately
    const handle2 = await resolveOrCreateExplicitCache({
      provider,
      projectId: 'p1',
      model: 'gemini-2.5-pro',
      system,
      stableParts: [{ kind: 'text' as const, text: makeLargeText(3_800) }],
      minTokensOverride: 4_096,
    });

    expect(handle2).toBeUndefined();
    expect(provider.callCount('createCache')).toBe(1);

    // Different model is unaffected by gemini-2.5-pro's learned threshold
    const handleOtherModel = await resolveOrCreateExplicitCache({
      provider,
      projectId: 'p1',
      model: 'gemini-custom-flash',
      system,
      stableParts,
      minTokensOverride: 4_096,
    });
    expect(handleOtherModel).toBe('cachedContents/fake-cache-1');
    expect(provider.callCount('createCache')).toBe(2);
    expect(await cachesRepo.count()).toBe(1);
  });
});

