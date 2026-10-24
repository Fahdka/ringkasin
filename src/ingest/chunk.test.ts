import { describe, expect, it } from 'vitest';
import { chunkSource } from './chunk';

describe('chunkSource', () => {
  it('emits chunks carrying sourceId, page boundaries, tokens, and stable SHA-256 hash', async () => {
    const input = {
      sourceId: 'src-1',
      projectId: 'proj-1',
      pages: [
        { index: 1, text: 'Halaman 1 membahas konsep dasar komputasi awan.' },
        { index: 2, text: 'Halaman 2 membahas arsitektur microservices.' },
      ],
    };

    const chunks = await chunkSource(input);
    expect(chunks.length).toBeGreaterThanOrEqual(1);

    const first = chunks[0]!;
    expect(first.sourceId).toBe('src-1');
    expect(first.projectId).toBe('proj-1');
    expect(first.pageStart).toBe(1);
    expect(first.pageEnd).toBe(2);
    expect(first.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(first.text).toContain('[p1]');
    expect(first.text).toContain('[p2]');
  });

  it('preserves code blocks and tables without splitting inside them', async () => {
    const tableBlock = `
| Nama | Nilai |
| --- | --- |
| A | 90 |
| B | 85 |
`.trim();

    const codeBlock = `
\`\`\`typescript
function hitung(x: number): number {
  return x * 2;
}
\`\`\`
`.trim();

    const input = {
      sourceId: 's1',
      projectId: 'p1',
      pages: [
        {
          index: 1,
          text: `Pengantar materi.\n\n${tableBlock}\n\n${codeBlock}\n\nPenutup bab.`,
        },
      ],
    };

    const chunks = await chunkSource(input);
    expect(chunks.length).toBe(1);
    expect(chunks[0]!.text).toContain(tableBlock);
    expect(chunks[0]!.text).toContain(codeBlock);
  });

  it('merges small tails under minimum tokens into previous chunk', async () => {
    // Large page followed by a very small tail page
    const longText = 'Kata '.repeat(3500); // ~5600 tokens
    const smallText = 'Ekor kecil hanya sedikit kata.';

    const input = {
      sourceId: 's1',
      projectId: 'p1',
      pages: [
        { index: 1, text: longText },
        { index: 2, text: smallText },
      ],
    };

    const chunks = await chunkSource(input);
    // Tail should be merged instead of creating a tiny orphan chunk
    expect(chunks.length).toBe(1);
    expect(chunks[0]!.text).toContain('Ekor kecil');
  });
});

