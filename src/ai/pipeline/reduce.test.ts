import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { OUTPUT_CAPS } from '../../config/limits';
import { db } from '../../db/db';
import { sectionsRepo } from '../../db/repos';
import type { NodeRecord, OutlineSection } from '../../db/types';
import { FakeProvider } from '../fake';
import { ProviderError } from '../provider';
import { runReduceForSection } from './reduce';

describe('Reduce phase: repair loop, truncation retry, and stable prefix ordering', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
  });

  const sampleOutlineSection: OutlineSection = {
    id: 'sec-1',
    title: 'Konsep Dasar Tumpukan (Stack)',
    nodeIds: ['proj-1:hash-0'],
  };

  const sampleNodes: NodeRecord[] = [
    {
      id: 'proj-1:hash-0',
      projectId: 'proj-1',
      sourceId: 'src-1',
      chunkHash: 'hash',
      promptVersion: '2026-10-24.1',
      model: 'gemini-2.5-flash',
      createdAt: Date.now(),
      node: {
        topic: 'Stack LIFO',
        summary: 'Tumpukan beroperasi dengan prinsip Last In First Out.',
        keyPoints: ['Push menambah ke atas', 'Pop mengambil dari atas'],
        definitions: [{ term: 'Stack', definition: 'Struktur data LIFO.' }],
        formulas: [],
        examples: [],
        comparisons: [],
        emphasis: true,
        pages: { from: 1, to: 1 },
      },
    },
  ];

  const validSectionOutput = {
    title: 'Konsep Dasar Tumpukan (Stack)',
    blocks: [
      {
        type: 'heading',
        level: 2,
        text: 'Definisi Utama',
      },
      {
        type: 'definitions',
        items: [{ term: 'Stack', definition: 'Struktur data linier LIFO.', star: true }],
      },
    ],
  };

  it('repairs invalid JSON/schema output with REPAIR_SUFFIX and succeeds', async () => {
    const provider = new FakeProvider();
    // 1st call: invalid schema (table headers length mismatch & empty blocks)
    provider.enqueueStructured({
      title: 'Konsep Dasar',
      blocks: [
        {
          type: 'table',
          headers: ['Kolom A', 'Kolom B'],
          rows: [['Hanya 1 sel']], // violates TableBlock refine
        },
      ],
    });
    // 2nd call (repair #1): valid output
    provider.enqueueStructured(validSectionOutput);

    const res = await runReduceForSection({
      projectId: 'proj-1',
      outlineSection: sampleOutlineSection,
      order: 0,
      sectionNodes: sampleNodes,
      coveredTerms: ['Array', 'Linked List'],
      courseName: 'Struktur Data',
      presetId: 'kisi_kisi',
      density: 'seimbang',
      outputLang: 'id',
      model: 'gemini-2.5-pro',
      provider,
    });

    expect(res.repairCount).toBe(1);
    expect(res.section.blocks).toHaveLength(2);
    expect(provider.callCount('generateStructured')).toBe(2);

    // Check parts ordering on first call: stable nodes first, volatile covered terms last
    const firstCallParts = provider.calls[0]?.parts ?? [];
    expect(firstCallParts[0]?.kind === 'text' && firstCallParts[0].text).toContain(
      'SECTION_KNOWLEDGE_NODES_JSON',
    );
    expect(firstCallParts[1]?.kind === 'text' && firstCallParts[1].text).toContain(
      'COVERED_TERMS_DIGEST: Array, Linked List',
    );

    // Check second call appended REPAIR_SUFFIX at the end
    const secondCallParts = provider.calls[1]?.parts ?? [];
    const lastPart = secondCallParts[secondCallParts.length - 1];
    expect(lastPart?.kind === 'text' && lastPart.text).toContain(
      'Your previous output failed validation:',
    );
    expect(lastPart?.kind === 'text' && lastPart.text).toContain(
      'every row must have exactly as many cells as headers',
    );

    // Written immediately to Dexie
    const stored = await sectionsRepo.get('sec-1');
    expect(stored?.title).toBe('Konsep Dasar Tumpukan (Stack)');
  });

  it('fails with error after 3 consecutive schema failures (1 initial + 2 repairs)', async () => {
    const provider = new FakeProvider();
    provider.enqueueStructured({ title: '', blocks: [] });
    provider.enqueueStructured({ title: '', blocks: [] });
    provider.enqueueStructured({ title: '', blocks: [] });

    await expect(
      runReduceForSection({
        projectId: 'proj-1',
        outlineSection: sampleOutlineSection,
        order: 0,
        sectionNodes: sampleNodes,
        coveredTerms: [],
        courseName: 'Struktur Data',
        presetId: 'kisi_kisi',
        density: 'seimbang',
        outputLang: 'id',
        model: 'gemini-2.5-pro',
        provider,
      }),
    ).rejects.toMatchObject({ kind: 'invalid_output' });

    expect(provider.callCount('generateStructured')).toBe(3);
  });

  it('retries once on truncation with 1.5x output cap and CONCISE_SUFFIX', async () => {
    const provider = new FakeProvider();
    provider.enqueueError(new ProviderError('truncated', 'MAX_TOKENS reached'));
    provider.enqueueStructured(validSectionOutput);

    const res = await runReduceForSection({
      projectId: 'proj-1',
      outlineSection: sampleOutlineSection,
      order: 0,
      sectionNodes: sampleNodes,
      coveredTerms: [],
      courseName: 'Struktur Data',
      presetId: 'kisi_kisi',
      density: 'seimbang',
      outputLang: 'id',
      model: 'gemini-2.5-pro',
      provider,
    });

    expect(res.truncationRetried).toBe(true);
    expect(provider.callCount('generateStructured')).toBe(2);
    expect(provider.calls[0]?.maxOutputTokens).toBe(OUTPUT_CAPS.effectiveMaxOutputTokens.reduce);
    expect(provider.calls[1]?.maxOutputTokens).toBe(
      Math.round(
        OUTPUT_CAPS.effectiveMaxOutputTokens.reduce * OUTPUT_CAPS.truncationRetryFactor,
      ),
    );
    const retryParts = provider.calls[1]?.parts ?? [];
    const lastPart = retryParts[retryParts.length - 1];
    expect(lastPart?.kind === 'text' && lastPart.text).toContain(
      'Your previous output was cut off.',
    );
  });
});

