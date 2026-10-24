import { describe, expect, it } from 'vitest';
import { parseInline, parseInlineWithWarnings } from './inline';

describe('parseInline basics', () => {
  it('returns plain text as one run', () => {
    expect(parseInline('halo dunia')).toEqual([{ text: 'halo dunia' }]);
  });
  it('returns nothing for an empty string', () => {
    expect(parseInline('')).toEqual([]);
  });
  it('parses bold', () => {
    expect(parseInline('a **tebal** b')).toEqual([
      { text: 'a ' },
      { text: 'tebal', bold: true },
      { text: ' b' },
    ]);
  });
  it('parses italic', () => {
    expect(parseInline('a *miring* b')).toEqual([
      { text: 'a ' },
      { text: 'miring', italic: true },
      { text: ' b' },
    ]);
  });
  it('parses code without interpreting markup inside', () => {
    expect(parseInline('pakai `a **b** $c$` ya')).toEqual([
      { text: 'pakai ' },
      { text: 'a **b** $c$', code: true },
      { text: ' ya' },
    ]);
  });
  it('parses superscript and subscript', () => {
    expect(parseInline('x^{2} dan H_{2}O')).toEqual([
      { text: 'x' },
      { text: '2', sup: true },
      { text: ' dan H' },
      { text: '2', sub: true },
      { text: 'O' },
    ]);
  });
  it('parses math spans through latexToUnicode', () => {
    const runs = parseInline('luas $\\pi r^2$ lingkaran');
    expect(runs).toEqual([{ text: 'luas π r' }, { text: '2', sup: true }, { text: ' lingkaran' }]);
  });
  it('reports latex warnings', () => {
    const { warnings } = parseInlineWithWarnings('$\\foo x$');
    expect(warnings).toEqual(['Perintah LaTeX tidak dikenal: \\foo']);
  });
});

describe('parseInline nesting', () => {
  it('nests italic inside bold', () => {
    expect(parseInline('**tebal *dan miring* lagi**')).toEqual([
      { text: 'tebal ', bold: true },
      { text: 'dan miring', bold: true, italic: true },
      { text: ' lagi', bold: true },
    ]);
  });
  it('nests bold inside italic', () => {
    expect(parseInline('*miring **tebal** lagi*')).toEqual([
      { text: 'miring ', italic: true },
      { text: 'tebal', italic: true, bold: true },
      { text: ' lagi', italic: true },
    ]);
  });
  it('handles triple asterisks as bold italic', () => {
    expect(parseInline('***penting***')).toEqual([{ text: 'penting', bold: true, italic: true }]);
  });
  it('allows bold inside a superscript', () => {
    expect(parseInline('x^{**n**}')).toEqual([{ text: 'x' }, { text: 'n', sup: true, bold: true }]);
  });
  it('keeps bold on math spans inside bold', () => {
    expect(parseInline('**nilai $\\alpha$**')).toEqual([{ text: 'nilai α', bold: true }]);
  });
  it('handles two adjacent bold spans', () => {
    expect(parseInline('**a** **b**')).toEqual([
      { text: 'a', bold: true },
      { text: ' ' },
      { text: 'b', bold: true },
    ]);
  });
});

describe('parseInline escapes', () => {
  it('escapes each marker', () => {
    expect(parseInline('\\*a\\* \\$5 \\^{x} \\_{y} \\`z\\`')).toEqual([
      { text: '*a* $5 ^{x} _{y} `z`' },
    ]);
  });
  it('keeps unknown backslashes literally', () => {
    expect(parseInline('C:\\temp')).toEqual([{ text: 'C:\\temp' }]);
  });
  it('does not treat an escaped asterisk as a closer', () => {
    expect(parseInline('**a\\*b**')).toEqual([{ text: 'a*b', bold: true }]);
  });
});

describe('parseInline unclosed markers', () => {
  it('renders unclosed bold literally', () => {
    expect(parseInline('**belum ditutup')).toEqual([{ text: '**belum ditutup' }]);
  });
  it('renders unclosed italic literally', () => {
    expect(parseInline('a *b')).toEqual([{ text: 'a *b' }]);
  });
  it('renders unclosed code literally', () => {
    expect(parseInline('a `b')).toEqual([{ text: 'a `b' }]);
  });
  it('renders unclosed math literally', () => {
    expect(parseInline('harga $5 saja')).toEqual([{ text: 'harga $5 saja' }]);
  });
  it('renders unclosed script literally', () => {
    expect(parseInline('x^{2')).toEqual([{ text: 'x^{2' }]);
    expect(parseInline('x^2 dan y_i')).toEqual([{ text: 'x^2 dan y_i' }]);
  });
  it('does not italicize spaced multiplication', () => {
    expect(parseInline('2 * 3 * 4')).toEqual([{ text: '2 * 3 * 4' }]);
  });
  it('keeps the closed span when another marker is unclosed', () => {
    expect(parseInline('**a *b* c')).toEqual([
      { text: '**a ' },
      { text: 'b', italic: true },
      { text: ' c' },
    ]);
  });
});
