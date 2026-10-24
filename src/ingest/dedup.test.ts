import { describe, expect, it } from 'vitest';
import {
  computeMinHashSignature,
  dedupParagraphs,
  estimateJaccard,
  get4GramHashes,
  normalizeParagraph,
} from './dedup';

describe('dedup helper functions', () => {
  it('normalizes paragraph for matching', () => {
    const raw = 'Algoritma, struktur data: dan Basis Data!';
    expect(normalizeParagraph(raw)).toBe('algoritma struktur data dan basis data');
  });

  it('generates 4-gram hashes deterministically', () => {
    const text = 'algoritma pengurutan cepat quick sort bekerja secara rekursif';
    const h1 = get4GramHashes(text);
    const h2 = get4GramHashes(text);
    expect(h1).toEqual(h2);
    expect(h1.length).toBeGreaterThan(0);
  });

  it('calculates minhash signature and Jaccard similarity', () => {
    const textA =
      'sistem terdistribusi adalah sekumpulan komputer independen yang tampak bagi pengguna sebagai satu sistem komputer tunggal yang koheren';
    const textB =
      'sistem terdistribusi adalah sekumpulan komputer independen yang tampak bagi pengguna sebagai satu sistem komputer tunggal yang koheren';

    const sigA = computeMinHashSignature(get4GramHashes(textA));
    const sigB = computeMinHashSignature(get4GramHashes(textB));

    const jaccard = estimateJaccard(sigA, sigB);
    expect(jaccard).toBe(1.0);
  });
});

describe('dedupParagraphs', () => {
  it('keeps identical or near-identical paragraph only once', () => {
    const items = [
      {
        ref: 'p1',
        text: 'Sistem terdistribusi adalah sekumpulan komputer independen yang tampak bagi pengguna sebagai satu sistem komputer tunggal yang koheren.',
        sourceId: 's1',
        pageIndex: 1,
      },
      {
        ref: 'p2',
        text: 'Sistem terdistribusi adalah sekumpulan komputer independen yang tampak bagi pengguna sebagai satu sistem komputer tunggal yang koheren.',
        sourceId: 's1',
        pageIndex: 2,
      },
      {
        ref: 'p3',
        text: 'Basis data relasional menggunakan model relasional tabel dengan kunci primer dan kunci asing untuk menjamin integritas referensial.',
        sourceId: 's1',
        pageIndex: 3,
      },
    ];

    const result = dedupParagraphs(items);
    expect(result.kept).toHaveLength(2);
    expect(result.dropped).toHaveLength(1);
    expect(result.report).toEqual([{ keptRef: 'p1', droppedRef: 'p2' }]);
  });

  it('never deduplicates short paragraphs under 8 words (headings, formulas)', () => {
    const items = [
      { ref: 'h1', text: 'Bab 1 Pendahuluan', sourceId: 's1', pageIndex: 1 },
      { ref: 'h2', text: 'Bab 1 Pendahuluan', sourceId: 's1', pageIndex: 2 },
      { ref: 'f1', text: 'E = mc^2', sourceId: 's1', pageIndex: 1 },
      { ref: 'f2', text: 'E = mc^2', sourceId: 's1', pageIndex: 2 },
    ];

    const result = dedupParagraphs(items);
    expect(result.kept).toHaveLength(4);
    expect(result.dropped).toHaveLength(0);
    expect(result.report).toHaveLength(0);
  });
});
