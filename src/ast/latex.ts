/**
 * LaTeX → Unicode converter for the supported subset (AGENTS.md section 7.2).
 *
 * The result is structured so the DOCX compiler (Stage 4) can emit real superscript and
 * subscript runs: `runs` carries the styling, `text` is a flat fallback string in which
 * sup/sub are rendered with Unicode characters when every character has one.
 */

export interface MathRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  sup?: boolean;
  sub?: boolean;
}

export interface LatexResult {
  runs: MathRun[];
  text: string;
  warnings: string[];
}

const GREEK: Record<string, string> = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  vartheta: 'ϑ',
  iota: 'ι',
  kappa: 'κ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  pi: 'π',
  varpi: 'ϖ',
  rho: 'ρ',
  varrho: 'ϱ',
  sigma: 'σ',
  varsigma: 'ς',
  tau: 'τ',
  upsilon: 'υ',
  phi: 'φ',
  varphi: 'φ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  Gamma: 'Γ',
  Delta: 'Δ',
  Theta: 'Θ',
  Lambda: 'Λ',
  Xi: 'Ξ',
  Pi: 'Π',
  Sigma: 'Σ',
  Upsilon: 'Υ',
  Phi: 'Φ',
  Psi: 'Ψ',
  Omega: 'Ω',
};

const SYMBOLS: Record<string, string> = {
  sum: '∑',
  prod: '∏',
  int: '∫',
  oint: '∮',
  infty: '∞',
  partial: '∂',
  nabla: '∇',
  leq: '≤',
  le: '≤',
  geq: '≥',
  ge: '≥',
  neq: '≠',
  ne: '≠',
  approx: '≈',
  equiv: '≡',
  propto: '∝',
  in: '∈',
  notin: '∉',
  subset: '⊂',
  subseteq: '⊆',
  supset: '⊃',
  supseteq: '⊇',
  cup: '∪',
  cap: '∩',
  sim: '∼',
  ll: '≪',
  gg: '≫',
  times: '×',
  cdot: '·',
  pm: '±',
  mp: '∓',
  div: '÷',
  circ: '∘',
  to: '→',
  rightarrow: '→',
  leftarrow: '←',
  Rightarrow: '⇒',
  Leftarrow: '⇐',
  leftrightarrow: '↔',
  Leftrightarrow: '⇔',
  forall: '∀',
  exists: '∃',
  emptyset: '∅',
  therefore: '∴',
  angle: '∠',
  ldots: '…',
  cdots: '⋯',
  dots: '…',
  langle: '⟨',
  rangle: '⟩',
};

const FUNCTION_NAMES = new Set([
  'sin',
  'cos',
  'tan',
  'cot',
  'sec',
  'csc',
  'log',
  'ln',
  'exp',
  'lim',
  'min',
  'max',
  'det',
  'arcsin',
  'arccos',
  'arctan',
  'sinh',
  'cosh',
  'tanh',
]);

const ESCAPED_LITERALS: Record<string, string> = {
  '{': '{',
  '}': '}',
  '%': '%',
  '&': '&',
  _: '_',
  '#': '#',
  $: '$',
  '|': '‖',
  ',': ' ',
  ';': ' ',
  ':': ' ',
  ' ': ' ',
  '!': '',
  '\\': ' ',
};

const SUPERSCRIPTS: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '−': '⁻',
  '=': '⁼',
  '(': '⁽',
  ')': '⁾',
  n: 'ⁿ',
  i: 'ⁱ',
};

const SUBSCRIPTS: Record<string, string> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
  '+': '₊',
  '-': '₋',
  '−': '₋',
  '=': '₌',
  '(': '₍',
  ')': '₎',
  a: 'ₐ',
  e: 'ₑ',
  o: 'ₒ',
  x: 'ₓ',
  h: 'ₕ',
  k: 'ₖ',
  l: 'ₗ',
  m: 'ₘ',
  n: 'ₙ',
  p: 'ₚ',
  s: 'ₛ',
  t: 'ₜ',
};

const COMBINING_OVERLINE = '\u0305';
const COMBINING_HAT = '\u0302';

type Style = Pick<MathRun, 'bold' | 'italic'>;

const isLetter = (ch: string): boolean => /[A-Za-z]/.test(ch);

function styleKey(run: MathRun): string {
  return `${run.bold ? 'b' : ''}|${run.italic ? 'i' : ''}|${run.sup ? 'p' : ''}|${run.sub ? 'u' : ''}`;
}

function mergeRuns(runs: MathRun[]): MathRun[] {
  const merged: MathRun[] = [];
  for (const run of runs) {
    if (run.text === '') continue;
    const last = merged[merged.length - 1];
    if (last && styleKey(last) === styleKey(run)) {
      last.text += run.text;
    } else {
      merged.push({ ...run });
    }
  }
  return merged;
}

function restyle(runs: MathRun[], patch: Partial<MathRun>): MathRun[] {
  return runs.map((run) => {
    const next: MathRun = { ...run, ...patch };
    if (patch.sup) delete next.sub;
    if (patch.sub) delete next.sup;
    return next;
  });
}

const plainLength = (runs: MathRun[]): number => runs.reduce((n, r) => n + r.text.length, 0);

const isSingleToken = (runs: MathRun[]): boolean =>
  runs.every((r) => !r.sup && !r.sub) && plainLength(runs) === 1;

function trimRuns(runs: MathRun[]): MathRun[] {
  const out = runs.map((r) => ({ ...r }));
  const first = out[0];
  if (first) first.text = first.text.replace(/^\s+/, '');
  const last = out[out.length - 1];
  if (last) last.text = last.text.replace(/\s+$/, '');
  return mergeRuns(out);
}

function mapScript(text: string, table: Record<string, string>): string | undefined {
  let out = '';
  for (const ch of text) {
    const mapped = table[ch];
    if (mapped === undefined) return undefined;
    out += mapped;
  }
  return out;
}

/** Flat string for a run list; sup/sub use Unicode digits/letters when available. */
export function runsToPlainText(runs: MathRun[]): string {
  return runs
    .map((run) => {
      if (run.sup) return mapScript(run.text, SUPERSCRIPTS) ?? `^(${run.text})`;
      if (run.sub) return mapScript(run.text, SUBSCRIPTS) ?? `_(${run.text})`;
      return run.text;
    })
    .join('');
}

class LatexParser {
  private pos = 0;
  private readonly src: string;
  readonly warnings: string[] = [];

  constructor(src: string) {
    this.src = src;
  }

  parseAll(): MathRun[] {
    return this.parseSequence(false);
  }

  private peek(): string {
    return this.src.charAt(this.pos);
  }

  private atEnd(): boolean {
    return this.pos >= this.src.length;
  }

  private skipSpaces(): void {
    while (!this.atEnd() && /\s/.test(this.peek())) this.pos += 1;
  }

  private warn(message: string): void {
    if (!this.warnings.includes(message)) this.warnings.push(message);
  }

  /** Parses until the end of input, or until the matching `}` when `inGroup` is true. */
  private parseSequence(inGroup: boolean): MathRun[] {
    const runs: MathRun[] = [];
    while (!this.atEnd()) {
      const ch = this.peek();
      if (ch === '}') {
        if (inGroup) {
          this.pos += 1;
          return mergeRuns(runs);
        }
        this.pos += 1;
        continue;
      }
      if (ch === '^' || ch === '_') {
        this.pos += 1;
        const arg = this.readArgument();
        runs.push(...restyle(arg, ch === '^' ? { sup: true } : { sub: true }));
        continue;
      }
      runs.push(...this.parseAtom());
    }
    return mergeRuns(runs);
  }

  /** One argument: a braced group, a command, or a single character. */
  private readArgument(): MathRun[] {
    this.skipSpaces();
    if (this.atEnd()) return [];
    return this.parseAtom();
  }

  private parseAtom(): MathRun[] {
    const ch = this.peek();
    if (ch === '{') {
      this.pos += 1;
      return this.parseSequence(true);
    }
    if (ch === '\\') return this.parseCommand();
    this.pos += 1;
    if (ch === '$') return [];
    if (ch === '~') return [{ text: ' ' }];
    return [{ text: ch }];
  }

  private readRawGroup(): string {
    this.skipSpaces();
    if (this.peek() !== '{') return this.atEnd() ? '' : this.src.charAt(this.pos++);
    this.pos += 1;
    let depth = 1;
    let out = '';
    while (!this.atEnd()) {
      const ch = this.src.charAt(this.pos++);
      if (ch === '{') depth += 1;
      if (ch === '}') {
        depth -= 1;
        if (depth === 0) return out;
      }
      out += ch;
    }
    return out;
  }

  private parseCommand(): MathRun[] {
    this.pos += 1; // backslash
    const next = this.peek();
    if (next === '') return [];
    if (!isLetter(next)) {
      this.pos += 1;
      const literal = ESCAPED_LITERALS[next];
      if (literal !== undefined) return literal === '' ? [] : [{ text: literal }];
      this.warn(`Perintah LaTeX tidak dikenal: \\${next}`);
      return [{ text: next }];
    }
    let name = '';
    while (isLetter(this.peek())) name += this.src.charAt(this.pos++);
    return this.applyCommand(name);
  }

  private styled(style: Style): MathRun[] {
    return restyle(this.readArgument(), style);
  }

  private accent(mark: string): MathRun[] {
    return this.readArgument().map((run) => ({
      ...run,
      text: Array.from(run.text, (c) => (c === ' ' ? c : c + mark)).join(''),
    }));
  }

  private applyCommand(name: string): MathRun[] {
    const greek = GREEK[name];
    if (greek !== undefined) return [{ text: greek }];
    const symbol = SYMBOLS[name];
    if (symbol !== undefined) return [{ text: symbol }];
    if (FUNCTION_NAMES.has(name)) return [{ text: name }];

    switch (name) {
      case 'frac':
      case 'dfrac':
      case 'tfrac': {
        const numerator = trimRuns(this.readArgument());
        const denominator = trimRuns(this.readArgument());
        if (isSingleToken(numerator) && isSingleToken(denominator)) {
          return mergeRuns([...numerator, { text: '/' }, ...denominator]);
        }
        return mergeRuns([
          { text: '(' },
          ...numerator,
          { text: ')/(' },
          ...denominator,
          { text: ')' },
        ]);
      }
      case 'sqrt': {
        let prefix: MathRun[] = [];
        if (this.peek() === '[') {
          const end = this.src.indexOf(']', this.pos);
          if (end > this.pos) {
            const degree = this.src.slice(this.pos + 1, end);
            this.pos = end + 1;
            prefix = [{ text: degree, sup: true }];
          }
        }
        const radicand = trimRuns(this.readArgument());
        return mergeRuns([...prefix, { text: '√(' }, ...radicand, { text: ')' }]);
      }
      case 'text':
      case 'textrm':
      case 'mathrm':
      case 'operatorname':
        return name === 'text' || name === 'textrm'
          ? [{ text: this.readRawGroup() }]
          : this.readArgument();
      case 'mathbf':
      case 'boldsymbol':
      case 'textbf':
        return this.styled({ bold: true });
      case 'mathit':
      case 'textit':
        return this.styled({ italic: true });
      case 'overline':
      case 'bar':
        return this.accent(COMBINING_OVERLINE);
      case 'hat':
        return this.accent(COMBINING_HAT);
      case 'left':
      case 'right':
        if (this.peek() === '.') this.pos += 1;
        return [];
      case 'quad':
      case 'qquad':
        return [{ text: '  ' }];
      default:
        this.warn(`Perintah LaTeX tidak dikenal: \\${name}`);
        return [{ text: name }];
    }
  }
}

export function latexToUnicode(latex: string): LatexResult {
  const parser = new LatexParser(latex);
  const runs = trimRuns(parser.parseAll());
  return { runs, text: runsToPlainText(runs), warnings: parser.warnings };
}
