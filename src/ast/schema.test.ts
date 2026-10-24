import { describe, expect, it } from 'vitest';
import {
  Block,
  CalloutBlock,
  CaseStudyBlock,
  CodeBlock,
  DefinitionsBlock,
  FormulaBlock,
  HeadingBlock,
  KnowledgeNode,
  ListBlock,
  MapOutput,
  Outline,
  ParagraphBlock,
  QABlock,
  SectionOutput,
  TableBlock,
} from './schema';

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) =>
  expect(schema.safeParse(v).success).toBe(true);
const bad = (schema: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) =>
  expect(schema.safeParse(v).success).toBe(false);

describe('heading', () => {
  it('accepts levels 2 and 3 only', () => {
    ok(HeadingBlock, { type: 'heading', level: 2, text: 'Judul' });
    ok(HeadingBlock, { type: 'heading', level: 3, text: 'Judul' });
    bad(HeadingBlock, { type: 'heading', level: 1, text: 'Judul' });
    bad(HeadingBlock, { type: 'heading', level: 4, text: 'Judul' });
  });
  it('enforces text length and non-empty after trim', () => {
    ok(HeadingBlock, { type: 'heading', level: 2, text: 'x'.repeat(120) });
    bad(HeadingBlock, { type: 'heading', level: 2, text: 'x'.repeat(121) });
    bad(HeadingBlock, { type: 'heading', level: 2, text: '   ' });
  });
  it('trims whitespace', () => {
    const r = HeadingBlock.parse({ type: 'heading', level: 2, text: '  Judul  ' });
    expect(r.text).toBe('Judul');
  });
});

describe('paragraph', () => {
  it('accepts up to 900 chars', () => {
    ok(ParagraphBlock, { type: 'paragraph', text: 'a'.repeat(900) });
    bad(ParagraphBlock, { type: 'paragraph', text: 'a'.repeat(901) });
    bad(ParagraphBlock, { type: 'paragraph', text: '' });
  });
});

describe('list', () => {
  it('requires 1 to 30 items', () => {
    ok(ListBlock, { type: 'list', ordered: true, items: ['a'] });
    bad(ListBlock, { type: 'list', ordered: true, items: [] });
    bad(ListBlock, { type: 'list', ordered: false, items: Array(31).fill('a') });
    ok(ListBlock, { type: 'list', ordered: false, items: Array(30).fill('a') });
  });
  it('requires boolean ordered and item length limit', () => {
    bad(ListBlock, { type: 'list', items: ['a'] });
    bad(ListBlock, { type: 'list', ordered: false, items: ['a'.repeat(301)] });
  });
});

describe('definitions', () => {
  it('accepts optional star', () => {
    ok(DefinitionsBlock, { type: 'definitions', items: [{ term: 'A', definition: 'b' }] });
    ok(DefinitionsBlock, {
      type: 'definitions',
      items: [{ term: 'A', definition: 'b', star: true }],
    });
    bad(DefinitionsBlock, {
      type: 'definitions',
      items: [{ term: 'A', definition: 'b', star: 'ya' }],
    });
  });
  it('enforces item limits', () => {
    bad(DefinitionsBlock, { type: 'definitions', items: [] });
    bad(DefinitionsBlock, {
      type: 'definitions',
      items: [{ term: 'A'.repeat(81), definition: 'b' }],
    });
    bad(DefinitionsBlock, {
      type: 'definitions',
      items: [{ term: 'A', definition: 'b'.repeat(401) }],
    });
  });
});

describe('table', () => {
  const base = { type: 'table', headers: ['A', 'B'], rows: [['1', '2']] };
  it('accepts a rectangular table with optional caption', () => {
    ok(TableBlock, base);
    ok(TableBlock, { ...base, caption: 'Perbandingan' });
  });
  it('rejects rows whose cell count differs from headers', () => {
    bad(TableBlock, { ...base, rows: [['1', '2', '3']] });
    bad(TableBlock, {
      ...base,
      rows: [
        ['1', '2'],
        ['3', '4', '5'],
      ],
    });
    const result = TableBlock.safeParse({ ...base, headers: ['A', 'B', 'C'] });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe(
        'every row must have exactly as many cells as headers',
      );
    }
  });
  it('enforces dimension limits', () => {
    bad(TableBlock, { ...base, headers: ['A'], rows: [['1']] });
    bad(TableBlock, { ...base, rows: [] });
    bad(TableBlock, {
      ...base,
      headers: Array(7).fill('h'),
      rows: [Array(7).fill('c')],
    });
    bad(TableBlock, { ...base, rows: Array(26).fill(['1', '2']) });
    bad(TableBlock, { ...base, rows: [['1', 'x'.repeat(201)]] });
  });
});

describe('callout', () => {
  it('accepts every variant and rejects unknown ones', () => {
    for (const variant of ['info', 'warning', 'exam_tip', 'mnemonic', 'example']) {
      ok(CalloutBlock, { type: 'callout', variant, text: 'isi' });
    }
    bad(CalloutBlock, { type: 'callout', variant: 'danger', text: 'isi' });
    ok(CalloutBlock, { type: 'callout', variant: 'info', title: 'T', text: 'isi' });
    bad(CalloutBlock, { type: 'callout', variant: 'info', title: 'T'.repeat(61), text: 'isi' });
    bad(CalloutBlock, { type: 'callout', variant: 'info', text: 'x'.repeat(601) });
  });
});

describe('formula', () => {
  it('accepts optional label and where', () => {
    ok(FormulaBlock, { type: 'formula', latex: 'E=mc^2' });
    ok(FormulaBlock, { type: 'formula', latex: 'E=mc^2', label: 'Einstein', where: 'm massa' });
    bad(FormulaBlock, { type: 'formula', latex: '' });
    bad(FormulaBlock, { type: 'formula', latex: 'x'.repeat(301) });
    bad(FormulaBlock, { type: 'formula', latex: 'x', where: 'w'.repeat(301) });
  });
});

describe('code', () => {
  it('keeps code untrimmed and enforces max length', () => {
    ok(CodeBlock, { type: 'code', code: '  indented\n' });
    ok(CodeBlock, { type: 'code', language: 'ts', code: 'a'.repeat(1500) });
    bad(CodeBlock, { type: 'code', code: 'a'.repeat(1501) });
    bad(CodeBlock, { type: 'code', code: '' });
    bad(CodeBlock, { type: 'code', language: 'l'.repeat(21), code: 'x' });
    expect(CodeBlock.parse({ type: 'code', code: '  x' }).code).toBe('  x');
  });
});

describe('qa', () => {
  const item = { q: 'Apa?', a: 'Itu.', kind: 'recall', difficulty: 1 };
  it('accepts valid items', () => {
    ok(QABlock, { type: 'qa', items: [item] });
    for (const kind of ['recall', 'concept', 'apply', 'case']) {
      ok(QABlock, { type: 'qa', items: [{ ...item, kind }] });
    }
  });
  it('rejects invalid kind, difficulty, and counts', () => {
    bad(QABlock, { type: 'qa', items: [{ ...item, kind: 'trick' }] });
    bad(QABlock, { type: 'qa', items: [{ ...item, difficulty: 4 }] });
    bad(QABlock, { type: 'qa', items: [{ ...item, difficulty: 0 }] });
    bad(QABlock, { type: 'qa', items: [] });
    bad(QABlock, { type: 'qa', items: Array(16).fill(item) });
    bad(QABlock, { type: 'qa', items: [{ ...item, q: 'q'.repeat(301) }] });
    bad(QABlock, { type: 'qa', items: [{ ...item, a: 'a'.repeat(601) }] });
  });
});

describe('case_study', () => {
  const base = { type: 'case_study', title: 'T', scenario: 's', questions: ['q'], answer: 'a' };
  it('accepts valid and rejects out of range', () => {
    ok(CaseStudyBlock, base);
    bad(CaseStudyBlock, { ...base, questions: [] });
    bad(CaseStudyBlock, { ...base, questions: Array(6).fill('q') });
    bad(CaseStudyBlock, { ...base, scenario: 's'.repeat(901) });
    bad(CaseStudyBlock, { ...base, answer: 'a'.repeat(901) });
    bad(CaseStudyBlock, { ...base, title: 't'.repeat(101) });
  });
});

describe('strict objects', () => {
  it('rejects unknown fields on every block type', () => {
    const samples: Record<string, unknown>[] = [
      { type: 'heading', level: 2, text: 'x' },
      { type: 'paragraph', text: 'x' },
      { type: 'list', ordered: true, items: ['x'] },
      { type: 'definitions', items: [{ term: 'a', definition: 'b' }] },
      { type: 'table', headers: ['a', 'b'], rows: [['1', '2']] },
      { type: 'callout', variant: 'info', text: 'x' },
      { type: 'formula', latex: 'x' },
      { type: 'code', code: 'x' },
      { type: 'qa', items: [{ q: 'q', a: 'a', kind: 'recall', difficulty: 1 }] },
      { type: 'case_study', title: 't', scenario: 's', questions: ['q'], answer: 'a' },
    ];
    for (const sample of samples) {
      ok(Block, sample);
      bad(Block, { ...sample, extra: 1 });
    }
  });
  it('rejects unknown fields on nested objects', () => {
    bad(DefinitionsBlock, {
      type: 'definitions',
      items: [{ term: 'a', definition: 'b', extra: 1 }],
    });
    bad(QABlock, {
      type: 'qa',
      items: [{ q: 'q', a: 'a', kind: 'recall', difficulty: 1, extra: 1 }],
    });
  });
  it('rejects an unknown block type', () => {
    bad(Block, { type: 'image', src: 'x' });
  });
});

describe('SectionOutput', () => {
  const block = { type: 'paragraph', text: 'isi' };
  it('accepts 1 to 60 blocks', () => {
    ok(SectionOutput, { title: 'Bab 1', blocks: [block] });
    ok(SectionOutput, { title: 'Bab 1', blocks: Array(60).fill(block) });
    bad(SectionOutput, { title: 'Bab 1', blocks: [] });
    bad(SectionOutput, { title: 'Bab 1', blocks: Array(61).fill(block) });
    bad(SectionOutput, { title: 'x'.repeat(81), blocks: [block] });
    bad(SectionOutput, { title: 'Bab 1', blocks: [block], extra: true });
  });
});

describe('KnowledgeNode and MapOutput', () => {
  const node = {
    topic: 'Topik',
    summary: 'Ringkasan',
    keyPoints: [],
    definitions: [],
    formulas: [],
    examples: [],
    comparisons: [],
    emphasis: false,
    pages: { from: 1, to: 2 },
  };
  it('accepts a minimal node', () => {
    ok(KnowledgeNode, node);
    ok(MapOutput, { nodes: [] });
    ok(MapOutput, { nodes: [node] });
  });
  it('rejects invalid pages and too many nodes', () => {
    bad(KnowledgeNode, { ...node, pages: { from: 0, to: 1 } });
    bad(KnowledgeNode, { ...node, pages: { from: 1.5, to: 2 } });
    bad(MapOutput, { nodes: Array(13).fill(node) });
    bad(KnowledgeNode, { ...node, comparisons: [{ items: ['a'], differences: 'd' }] });
    bad(KnowledgeNode, { ...node, extra: 1 });
  });
});

describe('Outline', () => {
  it('requires at least one section with at least one node id', () => {
    ok(Outline, { sections: [{ title: 'A', nodeIds: ['n1'] }] });
    bad(Outline, { sections: [] });
    bad(Outline, { sections: [{ title: 'A', nodeIds: [] }] });
    bad(Outline, { sections: Array(31).fill({ title: 'A', nodeIds: ['n1'] }) });
  });
});
