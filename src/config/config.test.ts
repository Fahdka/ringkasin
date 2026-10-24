import { describe, expect, it } from 'vitest';
import { CHUNK_LIMITS, CONCURRENCY, OUTPUT_CAPS, RETRY } from './limits';
import { getPreset, PRESETS } from './presets';

describe('limits', () => {
  it('matches the numbers in AGENTS.md', () => {
    expect(CHUNK_LIMITS).toEqual({ targetTokens: 6000, maxTokens: 8000, minTokens: 800 });
    expect(OUTPUT_CAPS.mapTokens).toBe(1500);
    expect(OUTPUT_CAPS.reduceTokens).toBe(3500);
    expect(CONCURRENCY).toMatchObject({ map: 3, vision: 2, reduce: 2 });
    expect(RETRY.maxAttempts).toBe(6);
  });
});

describe('presets', () => {
  it('lists the four presets from PROMPT_TEXTS section 11', () => {
    expect(PRESETS.map((p) => p.id)).toEqual([
      'kisi_kisi',
      'cheat_sheet',
      'active_recall',
      'deep_summary',
    ]);
    expect(getPreset('cheat_sheet')).toMatchObject({
      defaultColumns: 2,
      defaultFontPt: 9,
      defaultMargin: 'compact',
      defaultDensity: 'ringkas',
      defaultBlocksCap: 14,
    });
    expect(getPreset('deep_summary')).toMatchObject({ defaultFontPt: 11, defaultBlocksCap: 60 });
  });
});
