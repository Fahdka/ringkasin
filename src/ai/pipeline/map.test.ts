import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { OUTPUT_CAPS, THINKING_CONFIG_BY_PHASE } from '../../config/limits';
import { db } from '../../db/db';
import { nodesRepo } from '../../db/repos';
import type { ChunkRecord } from '../../db/types';
import { FakeProvider } from '../fake';
import { PROMPT_VERSION } from '../prompts';
import { ProviderError } from '../provider';
import { runMapForChunk } from './map';

describe('Map phase & cross-project cache isolation', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
  });

  const sampleNode = {
    topic: 'Pohon Biner (Binary Tree)',
    summary: 'Struktur data hierarkis di mana setiap simpul memiliki paling banyak dua anak.',
    keyPoints: ['Maksimal 2 anak per simpul (kiri dan kanan).'],
    definitions: [{ term: 'Binary Tree', definition: 'Pohon dengan derajat maksimum dua.' }],
    formulas: [{ latex: 'N = 2^h - 1', meaning: 'Jumlah simpul maksimum pada tinggi h.' }],
    examples: ['Pohon ekspresi aritmetika.'],
    comparisons: [],
    emphasis: true,
    pages: { from: 1, to: 2 },
  };

  const makeChunk = (projectId: string, sourceId: string, hash: string): ChunkRecord => ({
    id: `${projectId}-chunk-1`,
    projectId,
    sourceId,
    pageStart: 1,
    pageEnd: 2,
    tokens: 400,
    hash,
    text: '[p1] Materi Pohon Biner...',
  });

  it('skips API call on cache hit and triggers cache miss when promptVersion or model changes', async () => {
    const provider = new FakeProvider();
    provider.enqueueStructured({ nodes: [sampleNode] });

    const chunk = makeChunk('proj-1', 'src-1', 'abcdef1234567890abcdef1234567890');

    // First call: cache miss -> calls provider
    const first = await runMapForChunk({
      chunk,
      model: 'gemini-2.5-flash',
      provider,
      promptVersion: PROMPT_VERSION,
    });
    expect(first.cacheHit).toBe(false);
    expect(first.nodes).toHaveLength(1);
    expect(provider.callCount('generateStructured')).toBe(1);

    // Second call with identical hash + promptVersion + model: cache hit -> skips provider
    const second = await runMapForChunk({
      chunk,
      model: 'gemini-2.5-flash',
      provider,
      promptVersion: PROMPT_VERSION,
    });
    expect(second.cacheHit).toBe(true);
    expect(second.nodes).toHaveLength(1);
    expect(provider.callCount('generateStructured')).toBe(1);

    // Different promptVersion: cache miss -> calls provider
    provider.enqueueStructured({ nodes: [sampleNode] });
    const diffVersion = await runMapForChunk({
      chunk,
      model: 'gemini-2.5-flash',
      provider,
      promptVersion: '2026-10-25.2',
    });
    expect(diffVersion.cacheHit).toBe(false);
    expect(provider.callCount('generateStructured')).toBe(2);

    // Different model: cache miss -> calls provider
    provider.enqueueStructured({ nodes: [sampleNode] });
    const diffModel = await runMapForChunk({
      chunk,
      model: 'gemini-3.0-flash',
      provider,
      promptVersion: PROMPT_VERSION,
    });
    expect(diffModel.cacheHit).toBe(false);
    expect(provider.callCount('generateStructured')).toBe(3);
  });

  it('assigns project-scoped node IDs so two projects sharing the same chunk never overwrite each other', async () => {
    const provider = new FakeProvider();
    provider.enqueueStructured({ nodes: [sampleNode] });

    const sharedHash = '11223344556677889900aabbccddeeff';
    const chunkA = makeChunk('proj-A', 'src-A', sharedHash);
    const chunkB = makeChunk('proj-B', 'src-B', sharedHash);

    const resA = await runMapForChunk({
      chunk: chunkA,
      model: 'gemini-2.5-flash',
      provider,
    });
    expect(resA.cacheHit).toBe(false);
    expect(resA.nodes[0]?.id).toBe('proj-A:112233445566-0');

    // Project B runs on the same chunk hash: hits cache and clones node under proj-B ID
    const resB = await runMapForChunk({
      chunk: chunkB,
      model: 'gemini-2.5-flash',
      provider,
    });
    expect(resB.cacheHit).toBe(true);
    expect(resB.nodes[0]?.id).toBe('proj-B:112233445566-0');
    expect(provider.callCount('generateStructured')).toBe(1);

    // Both projects retain their own distinct NodeRecords in Dexie
    const nodesA = await nodesRepo.listByProject('proj-A');
    const nodesB = await nodesRepo.listByProject('proj-B');
    expect(nodesA).toHaveLength(1);
    expect(nodesB).toHaveLength(1);
    expect(nodesA[0]?.id).toBe('proj-A:112233445566-0');
    expect(nodesB[0]?.id).toBe('proj-B:112233445566-0');
    expect(nodesA[0]?.sourceId).toBe('src-A');
    expect(nodesB[0]?.sourceId).toBe('src-B');
  });

  it('sends thinkingConfig for Map and retries truncation with high thoughtsTokenCount once at 1.5x output cap before throwing detailed error', async () => {
    const provider = new FakeProvider();
    const firstTruncationErr = new ProviderError(
      'truncated',
      'Keluaran model terpotong karena mencapai batas token maksimum (MAX_TOKENS) (thoughtsTokenCount: 1450, candidatesTokenCount: 50).',
      200,
      undefined,
      {
        httpStatus: 200,
        finishReason: 'MAX_TOKENS',
        promptTokenCount: 320,
        candidatesTokenCount: 50,
        thoughtsTokenCount: 1450,
        model: 'gemini-3.5-flash-lite',
        modePath: 'schema',
        requestChars: 980,
      },
    );
    const secondTruncationErr = new ProviderError(
      'truncated',
      'Keluaran model terpotong karena mencapai batas token maksimum (MAX_TOKENS) (thoughtsTokenCount: 4900, candidatesTokenCount: 422).',
      200,
      undefined,
      {
        httpStatus: 200,
        finishReason: 'MAX_TOKENS',
        promptTokenCount: 350,
        candidatesTokenCount: 422,
        thoughtsTokenCount: 4900,
        model: 'gemini-3.5-flash-lite',
        modePath: 'schema',
        requestChars: 1120,
      },
    );

    provider.enqueueError(firstTruncationErr);
    provider.enqueueError(secondTruncationErr);

    const chunk = makeChunk('proj-trunc', 'src-trunc', '99887766554433221100aabbccddeeff');

    let caught: ProviderError | undefined;
    try {
      await runMapForChunk({
        chunk,
        model: 'gemini-3.5-flash-lite',
        provider,
      });
    } catch (err: unknown) {
      caught = err as ProviderError;
    }

    // Must have called generateStructured twice: initial + 1x truncation retry with 1.5x cap
    expect(provider.callCount('generateStructured')).toBe(2);
    const call1 = provider.calls[0]!;
    const call2 = provider.calls[1]!;

    expect(call1.thinkingConfig).toEqual(THINKING_CONFIG_BY_PHASE.map);
    expect(call1.maxOutputTokens).toBe(OUTPUT_CAPS.effectiveMaxOutputTokens.map);
    expect(call2.maxOutputTokens).toBe(
      Math.round(OUTPUT_CAPS.effectiveMaxOutputTokens.map * OUTPUT_CAPS.truncationRetryFactor),
    );

    expect(caught?.kind).toBe('truncated');
    expect(caught?.diagnostics?.thoughtsTokenCount).toBe(4900);
    expect(caught?.diagnostics?.finishReason).toBe('MAX_TOKENS');
  });
});

