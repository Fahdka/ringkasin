import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db/db';
import { outlinesRepo } from '../../db/repos';
import type { NodeRecord } from '../../db/types';
import { FakeProvider } from '../fake';
import { reconcileOutline, runOutlinePhase } from './outline';

describe('Outline phase & deterministic reconciliation', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
  });

  const makeNode = (
    id: string,
    topic: string,
    sourceId: string,
    fromPage: number,
  ): NodeRecord => ({
    id,
    projectId: 'proj-1',
    sourceId,
    chunkHash: 'hash-1',
    promptVersion: '2026-10-24.1',
    model: 'gemini-2.5-flash',
    createdAt: Date.now(),
    node: {
      topic,
      summary: `Ringkasan untuk ${topic}`,
      keyPoints: ['Poin penting 1'],
      definitions: [],
      formulas: [],
      examples: [],
      comparisons: [],
      emphasis: true,
      pages: { from: fromPage, to: fromPage + 1 },
    },
  });

  it('drops foreign IDs, removes duplicates, and attaches missing nodes to the nearest section', () => {
    const validNodes: NodeRecord[] = [
      makeNode('n1', 'Pengantar Graf', 'src-1', 1),
      makeNode('n2', 'BFS & DFS', 'src-1', 3),
      makeNode('n3', 'Algoritma Dijkstra', 'src-2', 1),
      makeNode('n4', 'Minimum Spanning Tree', 'src-2', 4),
    ];

    const rawOutline = {
      sections: [
        {
          title: 'Dasar Graf',
          // Contains n1, duplicate n1, and foreign id 'n-ghost'
          nodeIds: ['n1', 'n1', 'n-ghost'],
        },
        {
          title: 'Lintasan Terpendek',
          // Contains n3; n2 (from src-1) and n4 (from src-2) are missing!
          nodeIds: ['n3', 'n1'], // n1 repeated across section too
        },
      ],
    };

    const result = reconcileOutline(rawOutline, validNodes);

    // Every valid node appears exactly once
    const allIds = result.sections.flatMap((s) => s.nodeIds);
    expect(allIds.sort()).toEqual(['n1', 'n2', 'n3', 'n4']);

    // n2 (src-1, p3) should attach to 'Dasar Graf' (which has n1 from src-1, p1)
    expect(result.sections[0]?.nodeIds).toEqual(['n1', 'n2']);
    // n4 (src-2, p4) should attach to 'Lintasan Terpendek' (which has n3 from src-2, p1)
    expect(result.sections[1]?.nodeIds).toEqual(['n3', 'n4']);

    // Warnings recorded for foreign, duplicate, and missing nodes
    expect(result.warnings.some((w) => w.includes('n-ghost'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('duplikat'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('n2'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('n4'))).toBe(true);
  });

  it('persists reconciled OutlineRecord to Dexie via runOutlinePhase', async () => {
    const provider = new FakeProvider();
    const nodes = [
      makeNode('n1', 'Topik 1', 'src-1', 1),
      makeNode('n2', 'Topik 2', 'src-1', 5),
    ];

    provider.enqueueStructured({
      sections: [{ title: 'Bagian Pertama', nodeIds: ['n1'] }], // n2 missing
    });

    const res = await runOutlinePhase({
      projectId: 'proj-1',
      nodes,
      outputLang: 'id',
      model: 'gemini-2.5-pro',
      provider,
    });

    expect(res.outline.sections[0]?.nodeIds).toEqual(['n1', 'n2']);
    expect(res.warnings).toHaveLength(1);

    const saved = await outlinesRepo.getForProject('proj-1');
    expect(saved?.sections[0]?.nodeIds).toEqual(['n1', 'n2']);
  });
});

