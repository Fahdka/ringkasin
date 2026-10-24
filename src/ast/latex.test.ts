import { describe, expect, it } from 'vitest';
import { latexToUnicode, runsToPlainText } from './latex';

const text = (src: string) => latexToUnicode(src).text;

describe('latexToUnicode: Greek, symbols, operators', () => {
  it('converts Greek letters', () => {
    expect(text('\\alpha + \\beta = \\gamma')).toBe('α + β = γ');
    expect(text('\\Delta\\Sigma\\Omega\\pi\\theta\\lambda\\mu')).toBe('ΔΣΩπθλμ');
  });
  it('converts big operators and calculus symbols', () => {
    expect(text('\\sum\\prod\\int\\infty\\partial\\nabla')).toBe('∑∏∫∞∂∇');
  });
  it('converts relations', () => {
    expect(text('a \\leq b \\geq c \\neq d \\approx e \\equiv f')).toBe('a ≤ b ≥ c ≠ d ≈ e ≡ f');
    expect(text('a \\propto b \\in C \\subset D')).toBe('a ∝ b ∈ C ⊂ D');
  });
  it('converts operators and arrows', () => {
    expect(text('a \\times b \\cdot c \\pm d')).toBe('a × b · c ± d');
    expect(text('A \\to B \\rightarrow C \\Rightarrow D \\leftrightarrow E')).toBe(
      'A → B → C ⇒ D ↔ E',
    );
  });
  it('keeps named functions', () => {
    expect(text('\\sin x + \\log y')).toBe('sin x + log y');
  });
});

describe('latexToUnicode: fractions and roots', () => {
  it('uses a/b when both parts are single tokens', () => {
    expect(text('\\frac{a}{b}')).toBe('a/b');
    expect(text('\\frac12')).toBe('1/2');
  });
  it('uses (a)/(b) otherwise', () => {
    expect(text('\\frac{a+b}{c}')).toBe('(a+b)/(c)');
    expect(text('\\frac{1}{2m}')).toBe('(1)/(2m)');
  });
  it('nests fractions', () => {
    expect(text('\\frac{\\frac{a}{b}}{c+d}')).toBe('(a/b)/(c+d)');
  });
  it('converts sqrt', () => {
    expect(text('\\sqrt{x}')).toBe('√(x)');
    expect(text('\\sqrt{a^2+b^2}')).toBe('√(a²+b²)');
  });
});

describe('latexToUnicode: scripts as runs', () => {
  it('emits sup runs for ^{} and single-char ^', () => {
    const { runs } = latexToUnicode('x^{10} + y^2');
    expect(runs).toEqual([
      { text: 'x' },
      { text: '10', sup: true },
      { text: ' + y' },
      { text: '2', sup: true },
    ]);
  });
  it('emits sub runs for _{} and single-char _', () => {
    const { runs } = latexToUnicode('a_{ij} + b_i');
    expect(runs).toEqual([
      { text: 'a' },
      { text: 'ij', sub: true },
      { text: ' + b' },
      { text: 'i', sub: true },
    ]);
  });
  it('combines sub and sup on one base', () => {
    const { runs } = latexToUnicode('x_i^2');
    expect(runs).toEqual([{ text: 'x' }, { text: 'i', sub: true }, { text: '2', sup: true }]);
  });
  it('accepts a command as a script argument', () => {
    expect(latexToUnicode('e^\\alpha').runs).toEqual([{ text: 'e' }, { text: 'α', sup: true }]);
  });
  it('flattens scripts to Unicode when every character has one', () => {
    expect(text('x^2 + y_1')).toBe('x² + y₁');
    expect(text('x^{n+1}')).toBe('xⁿ⁺¹');
  });
  it('flattens unmapped scripts to ^(..) and _(..)', () => {
    expect(text('x^{abc}')).toBe('x^(abc)');
    expect(text('x_{xyz}')).toBe('x_(xyz)');
  });
  it('exposes runsToPlainText for DOCX fallbacks', () => {
    expect(runsToPlainText([{ text: 'm' }, { text: '2', sup: true }])).toBe('m²');
  });
});

describe('latexToUnicode: text and styling commands', () => {
  it('keeps \\text content verbatim including spaces', () => {
    expect(text('\\text{jika } x > 0')).toBe('jika  x > 0');
    expect(text('v = 3 \\text{ m/s}')).toBe('v = 3  m/s');
  });
  it('applies bold for \\mathbf', () => {
    expect(latexToUnicode('\\mathbf{F} = m a').runs).toEqual([
      { text: 'F', bold: true },
      { text: ' = m a' },
    ]);
  });
  it('passes \\mathrm through as plain text', () => {
    expect(latexToUnicode('\\mathrm{d}x').runs).toEqual([{ text: 'dx' }]);
  });
  it('adds combining marks for \\overline and \\hat', () => {
    expect(text('\\overline{x}')).toBe('x\u0305');
    expect(text('\\hat{y}')).toBe('y\u0302');
  });
  it('drops \\left and \\right and a null delimiter', () => {
    expect(text('\\left( a + b \\right)')).toBe('( a + b )');
    expect(text('\\left. x \\right|')).toBe('x |');
  });
});

describe('latexToUnicode: warnings', () => {
  it('drops the backslash of unknown commands and warns once per command', () => {
    const result = latexToUnicode('\\foo x + \\foo y + \\baz');
    expect(result.text).toBe('foo x + foo y + baz');
    expect(result.warnings).toEqual([
      'Perintah LaTeX tidak dikenal: \\foo',
      'Perintah LaTeX tidak dikenal: \\baz',
    ]);
  });
  it('does not warn for the supported subset', () => {
    const src =
      '\\frac{\\alpha}{\\beta} + \\sqrt{x} \\leq \\sum_{i=1}^{n} x_i \\times \\text{a} \\mathbf{b} \\overline{c} \\hat{d}';
    expect(latexToUnicode(src).warnings).toEqual([]);
  });
});

describe('latexToUnicode: no raw LaTeX remains', () => {
  const samples = [
    'E = mc^2',
    '\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
    '\\sum_{i=1}^{n} \\frac{x_i}{n} \\approx \\bar{x}',
    '\\int_0^\\infty e^{-x} dx = 1',
    '\\nabla \\cdot \\mathbf{E} = \\frac{\\rho}{\\epsilon}',
    'P(A) \\leq \\frac{P(A)}{P(B)} \\Rightarrow \\text{benar}',
    '\\left( \\frac{a}{b} \\right)^{2} \\to \\infty',
  ];
  it.each(samples)('has no backslash or dollar in %s (supported subset)', (src) => {
    const { text: out, runs, warnings } = latexToUnicode(src);
    const all = out + runs.map((r) => r.text).join('');
    expect(all).not.toMatch(/[\\$]/);
    expect(warnings).toEqual([]);
  });
  it('removes stray dollar signs', () => {
    expect(text('a $ b')).toBe('a  b');
  });
});

describe('latexToUnicode: escapes and edge cases', () => {
  it('converts escaped literals', () => {
    expect(text('50\\% \\{a\\}')).toBe('50% {a}');
  });
  it('tolerates unbalanced braces and trailing backslash', () => {
    expect(text('{a')).toBe('a');
    expect(text('a}')).toBe('a');
    expect(text('a\\')).toBe('a');
  });
  it('handles empty input', () => {
    expect(latexToUnicode('')).toEqual({ runs: [], text: '', warnings: [] });
  });
});
