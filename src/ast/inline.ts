/**
 * Inline markup parser (AGENTS.md section 7.1).
 *
 * Supported: **bold**, *italic*, `code`, ^{superscript}, _{subscript}, $math$.
 * Escapes: \* \$ \^ \_ \` (a backslash before anything else stays literal).
 * Unclosed markers render literally. No HTML. Math spans go through `latexToUnicode`.
 */
import { latexToUnicode, type MathRun } from './latex';

export interface Run extends MathRun {
  code?: boolean;
}

export interface InlineResult {
  runs: Run[];
  warnings: string[];
}

const ESCAPABLE = new Set(['*', '$', '^', '_', '`']);

type Flags = Pick<Run, 'bold' | 'italic' | 'sup' | 'sub'>;

const isSpace = (ch: string | undefined): boolean => ch === undefined || /\s/.test(ch);

function flagsKey(run: Run): string {
  return [run.bold, run.italic, run.code, run.sup, run.sub].map((f) => (f ? '1' : '0')).join('');
}

function mergeRuns(runs: Run[]): Run[] {
  const merged: Run[] = [];
  for (const run of runs) {
    if (run.text === '') continue;
    const last = merged[merged.length - 1];
    if (last && flagsKey(last) === flagsKey(run)) {
      last.text += run.text;
    } else {
      merged.push({ ...run });
    }
  }
  return merged;
}

function withFlags(text: string, flags: Flags, extra: Partial<Run> = {}): Run {
  const run: Run = { text, ...extra };
  if (flags.bold) run.bold = true;
  if (flags.italic) run.italic = true;
  if (flags.sup) run.sup = true;
  if (flags.sub) run.sub = true;
  return run;
}

function starRunLength(s: string, i: number): number {
  let k = 0;
  while (s.charAt(i + k) === '*') k += 1;
  return k;
}

/** Index of the closing unescaped `ch` at or after `from`, or -1. */
function findUnescaped(s: string, from: number, ch: string): number {
  for (let i = from; i < s.length; i += 1) {
    const c = s.charAt(i);
    if (c === '\\') {
      i += 1;
    } else if (c === ch) {
      return i;
    }
  }
  return -1;
}

/** Index of the `}` matching an already-consumed `{`, or -1. */
function findClosingBrace(s: string, from: number): number {
  let depth = 1;
  for (let i = from; i < s.length; i += 1) {
    const c = s.charAt(i);
    if (c === '\\') {
      i += 1;
    } else if (c === '{') {
      depth += 1;
    } else if (c === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Finds the start index of the closing delimiter made of `n` asterisks.
 * Spans of code and math, and escaped characters, are skipped.
 */
function findStarClose(s: string, from: number, n: number): number {
  for (let i = from; i < s.length;) {
    const c = s.charAt(i);
    if (c === '\\') {
      i += 2;
    } else if (c === '`' || c === '$') {
      const end = findUnescaped(s, i + 1, c);
      i = end === -1 ? i + 1 : end + 1;
    } else if (c === '*') {
      const k = starRunLength(s, i);
      const matches = n === 1 ? k === 1 : k >= n;
      const closeStart = i + k - n;
      if (matches && closeStart > from && !isSpace(s[closeStart - 1])) return closeStart;
      i += k;
    } else {
      i += 1;
    }
  }
  return -1;
}

function parse(s: string, flags: Flags, warnings: string[]): Run[] {
  const runs: Run[] = [];
  let literal = '';
  const flush = (): void => {
    if (literal !== '') {
      runs.push(withFlags(literal, flags));
      literal = '';
    }
  };
  const emit = (produced: Run[]): void => {
    flush();
    runs.push(...produced);
  };

  let i = 0;
  while (i < s.length) {
    const c = s.charAt(i);

    if (c === '\\') {
      const next = s.charAt(i + 1);
      if (ESCAPABLE.has(next)) {
        literal += next;
        i += 2;
      } else {
        literal += c;
        i += 1;
      }
      continue;
    }

    if (c === '*') {
      const k = starRunLength(s, i);
      let consumed = false;
      // A run of two or more stars never falls back to italic: unclosed bold stays literal.
      const candidates = k >= 3 ? [3, 2] : [k];
      for (const n of candidates) {
        if (isSpace(s[i + n])) continue;
        const start = i + n;
        const close = findStarClose(s, start, n);
        if (close === -1) continue;
        const inner: Flags = { ...flags };
        if (n >= 2) inner.bold = true;
        if (n === 1 || n === 3) inner.italic = true;
        emit(parse(s.slice(start, close), inner, warnings));
        i = close + n;
        consumed = true;
        break;
      }
      if (!consumed) {
        literal += '*'.repeat(k);
        i += k;
      }
      continue;
    }

    if (c === '`') {
      const end = s.indexOf('`', i + 1);
      if (end > i + 1) {
        emit([withFlags(s.slice(i + 1, end), flags, { code: true })]);
        i = end + 1;
      } else {
        literal += c;
        i += 1;
      }
      continue;
    }

    if ((c === '^' || c === '_') && s.charAt(i + 1) === '{') {
      const end = findClosingBrace(s, i + 2);
      if (end > i + 2) {
        const inner: Flags = { ...flags };
        delete inner.sup;
        delete inner.sub;
        if (c === '^') inner.sup = true;
        else inner.sub = true;
        emit(parse(s.slice(i + 2, end), inner, warnings));
        i = end + 1;
        continue;
      }
    }

    if (c === '$') {
      const end = findUnescaped(s, i + 1, '$');
      if (end > i + 1) {
        const math = latexToUnicode(s.slice(i + 1, end));
        for (const warning of math.warnings) {
          if (!warnings.includes(warning)) warnings.push(warning);
        }
        emit(
          math.runs.map((run) => {
            const out: Run = { ...run };
            if (flags.bold) out.bold = true;
            if (flags.italic) out.italic = true;
            if (flags.sup && !out.sub) out.sup = true;
            if (flags.sub && !out.sup) out.sub = true;
            return out;
          }),
        );
        i = end + 1;
        continue;
      }
    }

    literal += c;
    i += 1;
  }
  flush();
  return runs;
}

export function parseInlineWithWarnings(source: string): InlineResult {
  const warnings: string[] = [];
  return { runs: mergeRuns(parse(source, {}, warnings)), warnings };
}

export function parseInline(source: string): Run[] {
  return parseInlineWithWarnings(source).runs;
}
