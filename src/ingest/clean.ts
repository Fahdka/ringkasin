import { CLEAN_LIMITS } from '../config/limits';
import { countTokenFeatures, estimateTokens } from '../lib/tokens';
import type { CleaningReport } from '../db/types';

export interface CleanOptions {
  dropBibliography?: boolean;
}

export interface CleanedPageResult {
  index: number;
  rawText: string;
  cleanText: string;
  rawTokens: number;
  cleanTokens: number;
  dropped: boolean;
  dropReason?: string;
}

export interface CleanSourceResult {
  pages: CleanedPageResult[];
  cleanTokens: number;
  rawTokens: number;
  report: CleaningReport;
}

/**
 * 1. Normalize Unicode (NFKC), convert \r\n, collapse spaces/tabs,
 * collapse 3+ blank lines to 1, strip zero-width chars, rejoin hyphenated words.
 */
export function normalizeText(text: string): string {
  // Strip zero-width characters: \u200B-\u200D, \uFEFF
  let s = text.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '');

  // Convert \r\n and \r to \n
  s = s.replace(/\r\n|\r/g, '\n');

  // Rejoin words hyphenated across line breaks: e.g. "pemro-\ngraman" -> "pemrograman"
  // Keep true punctuation or list markers intact: letter + hyphen + newline + letter
  s = s.replace(/(\p{L})-\n(\p{L})/gu, '$1$2');

  // Collapse horizontal whitespace runs (spaces & tabs) to a single space
  s = s.replace(/[^\S\n]+/g, ' ');

  // Trim spaces at ends of lines
  s = s.replace(/[^\S\n]+$/gm, '').replace(/^[^\S\n]+/gm, '');

  // Collapse 3 or more blank lines (newlines) to at most 2 newlines (1 blank line between blocks)
  s = s.replace(/\n{3,}/g, '\n\n');

  return s.trim();
}

/**
 * 2. Drop page-number lines:
 * ^\s*(page|halaman|hlm\.?)?\s*\d+(\s*(/|of|dari)\s*\d+)?\s*$
 * and lone roman numerals on their own line.
 */
const PAGE_NUMBER_REGEX =
  /^\s*(?:page|halaman|hlm\.?)?\s*\d+(?:\s*(?:\/|of|dari)\s*\d+)?\s*$/i;
const ROMAN_NUMERAL_REGEX =
  /^\s*(?:[ivxlcdm]+|[IVXLCDM]+)\s*$/;

export function isPageNumberLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length === 0) return false;
  return PAGE_NUMBER_REGEX.test(trimmed) || ROMAN_NUMERAL_REGEX.test(trimmed);
}

export function dropPageNumbers(text: string): { text: string; removedCount: number } {
  const lines = text.split('\n');
  let removedCount = 0;
  const kept: string[] = [];

  for (const line of lines) {
    if (isPageNumberLine(line)) {
      removedCount += 1;
    } else {
      kept.push(line);
    }
  }

  return { text: kept.join('\n'), removedCount };
}

/**
 * 3. Repeated header/footer removal:
 * For sources with at least 3 pages, normalize each line (lowercase, digits replaced by #, whitespace collapsed);
 * any normalized line appearing on at least 40% of pages within first 3 or last 3 lines is removed everywhere.
 */
function normalizeHeaderFooterLine(line: string): string {
  return line.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
}

export function findRepeatedHeadersFooters(pagesText: string[]): Set<string> {
  if (pagesText.length < CLEAN_LIMITS.headerFooterMinPages) {
    return new Set();
  }

  const threshold = Math.ceil(pagesText.length * CLEAN_LIMITS.headerFooterRatio);
  const linePageCount = new Map<string, Set<number>>();

  pagesText.forEach((pText, pageIdx) => {
    const lines = pText.split('\n').filter((l) => l.trim().length > 0);
    if (lines.length === 0) return;

    const firstLines = lines.slice(0, CLEAN_LIMITS.headerFooterLines);
    const lastLines = lines.slice(Math.max(0, lines.length - CLEAN_LIMITS.headerFooterLines));
    const candidates = new Set([...firstLines, ...lastLines]);

    for (const rawLine of candidates) {
      const norm = normalizeHeaderFooterLine(rawLine);
      if (norm.length < 3) continue; // Ignore trivial symbols or tiny lines

      let set = linePageCount.get(norm);
      if (!set) {
        set = new Set();
        linePageCount.set(norm, set);
      }
      set.add(pageIdx);
    }
  });

  const repeated = new Set<string>();
  for (const [norm, pages] of linePageCount.entries()) {
    if (pages.size >= threshold) {
      repeated.add(norm);
    }
  }

  return repeated;
}

export function removeRepeatedLines(text: string, repeatedPatterns: Set<string>): { text: string; removedCount: number } {
  if (repeatedPatterns.size === 0) return { text, removedCount: 0 };

  const lines = text.split('\n');
  let removedCount = 0;
  const kept: string[] = [];

  for (const line of lines) {
    const norm = normalizeHeaderFooterLine(line);
    if (repeatedPatterns.has(norm)) {
      removedCount += 1;
    } else {
      kept.push(line);
    }
  }

  return { text: kept.join('\n'), removedCount };
}

/**
 * 4. Table of contents:
 * Drop lines with dot leaders (.{4,}\s*\d+$) and the block under a
 * Daftar Isi|Table of Contents|Contents heading until the first non-leader paragraph.
 */
const TOC_HEADING_REGEX = /^(?:daftar\s+isi|table\s+of\s+contents|contents)\b/i;
const DOT_LEADER_REGEX = /\.{3,}\s*\d+\s*$/;

export function dropTableOfContents(text: string): { text: string; removedCount: number } {
  const lines = text.split('\n');
  const kept: string[] = [];
  let inTocBlock = false;
  let removedCount = 0;

  for (const line of lines) {
    const trimmed = line.trim();

    if (TOC_HEADING_REGEX.test(trimmed)) {
      inTocBlock = true;
      removedCount += 1;
      continue;
    }

    if (inTocBlock) {
      if (DOT_LEADER_REGEX.test(trimmed) || isPageNumberLine(trimmed) || trimmed === '') {
        removedCount += 1;
        continue;
      }
      // If we encounter a normal paragraph without dot leaders, exit TOC block
      inTocBlock = false;
    }

    if (DOT_LEADER_REGEX.test(trimmed)) {
      removedCount += 1;
      continue;
    }

    kept.push(line);
  }

  return { text: kept.join('\n'), removedCount };
}

/**
 * 5. Bibliography:
 * From a Daftar Pustaka|Referensi|References|Bibliography heading to the end of the source, drop.
 * Setting dropBibliography default ON.
 */
const BIBLIOGRAPHY_REGEX = /^(?:daftar\s+pustaka|referensi|references|bibliography)\s*$/i;

export function dropBibliographyFromPages(pagesText: string[]): { pagesText: string[]; removedLineCount: number } {
  let found = false;
  let removedLineCount = 0;
  const out: string[] = [];

  for (const pText of pagesText) {
    if (found) {
      const lineCount = pText.split('\n').filter((l) => l.trim().length > 0).length;
      removedLineCount += lineCount;
      out.push('');
      continue;
    }

    const lines = pText.split('\n');
    const keptLines: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (BIBLIOGRAPHY_REGEX.test(line.trim())) {
        found = true;
        removedLineCount += lines.length - i;
        break;
      }
      keptLines.push(line);
    }
    out.push(keptLines.join('\n'));
  }

  return { pagesText: out, removedLineCount };
}

/**
 * 6. Boilerplate slides:
 * Drop pages whose entire text matches agenda/outline/thanks/Q&A patterns
 * (Terima kasih, Thank you, Questions?, Agenda, Outline, Learning objectives, Tujuan pembelajaran)
 * and is under 25 words.
 */
const BOILERPLATE_PATTERNS = [
  /terima\s+kasih/i,
  /thank\s+you/i,
  /questions\?/i,
  /tanya\s+jawab/i,
  /^agenda\b/i,
  /^outline\b/i,
  /learning\s+objectives?/i,
  /tujuan\s+pembelajaran/i,
];

export function isBoilerplatePage(text: string): boolean {
  const norm = normalizeText(text);
  if (!norm) return false;

  const features = countTokenFeatures(norm);
  if (features.words > CLEAN_LIMITS.boilerplateMaxWords) return false;

  return BOILERPLATE_PATTERNS.some((pat) => pat.test(norm));
}

/**
 * 7. Build-up slides:
 * If the normalized line set of page i is contained at 80% or more within page i+1, drop page i.
 */
export function isBuildUpSlide(pageA: string, pageB: string): boolean {
  const linesA = new Set(
    pageA
      .split('\n')
      .map((l) => l.trim().toLowerCase())
      .filter((l) => l.length > 3),
  );
  if (linesA.size === 0) return false;

  const linesB = new Set(
    pageB
      .split('\n')
      .map((l) => l.trim().toLowerCase())
      .filter((l) => l.length > 3),
  );
  if (linesB.size === 0) return false;

  let common = 0;
  for (const line of linesA) {
    if (linesB.has(line)) common += 1;
  }

  return common / linesA.size >= CLEAN_LIMITS.buildUpContainment;
}

/**
 * Cleans all pages for a single source, generating an exact cleaning report and savings.
 */
export function cleanSource(
  rawPages: { index: number; text: string }[],
  options: CleanOptions = { dropBibliography: true },
): CleanSourceResult {
  const report: CleaningReport = {
    rawTokens: 0,
    cleanTokens: 0,
    removedPageNumbers: 0,
    removedHeaderFooterLines: 0,
    removedTocLines: 0,
    removedBibliographyLines: 0,
    droppedBoilerplatePages: 0,
    droppedBuildUpPages: 0,
    dedup: [],
  };

  // Step 1 & 2: Normalize and drop page numbers per page
  let currentPages = rawPages.map((p) => {
    report.rawTokens += estimateTokens(p.text);
    const norm = normalizeText(p.text);
    const { text: noPageNum, removedCount: pNumCount } = dropPageNumbers(norm);
    report.removedPageNumbers += pNumCount;
    return { index: p.index, raw: p.text, text: noPageNum, dropped: false, reason: '' };
  });

  // Step 3: Repeated header/footer removal across pages
  const repeatedPatterns = findRepeatedHeadersFooters(currentPages.map((p) => p.text));
  currentPages = currentPages.map((p) => {
    const { text: noHdrFtr, removedCount: hfCount } = removeRepeatedLines(p.text, repeatedPatterns);
    report.removedHeaderFooterLines += hfCount;
    return { ...p, text: noHdrFtr };
  });

  // Step 4: Table of contents
  currentPages = currentPages.map((p) => {
    const { text: noToc, removedCount: tocCount } = dropTableOfContents(p.text);
    report.removedTocLines += tocCount;
    return { ...p, text: noToc };
  });

  // Step 5: Bibliography (if enabled)
  if (options.dropBibliography !== false) {
    const pageTexts = currentPages.map((p) => p.text);
    const { pagesText: noBibTexts, removedLineCount: bibCount } = dropBibliographyFromPages(pageTexts);
    report.removedBibliographyLines += bibCount;
    currentPages = currentPages.map((p, idx) => ({
      ...p,
      text: noBibTexts[idx] ?? '',
    }));
  }

  // Step 6: Boilerplate slides
  currentPages = currentPages.map((p) => {
    if (isBoilerplatePage(p.text)) {
      report.droppedBoilerplatePages += 1;
      return { ...p, dropped: true, reason: 'Boilerplate slide (agenda/penutup)' };
    }
    return p;
  });

  // Step 7: Build-up slides (compare page i with page i+1)
  for (let i = 0; i < currentPages.length - 1; i++) {
    const curr = currentPages[i]!;
    const next = currentPages[i + 1]!;
    if (!curr.dropped && !next.dropped && isBuildUpSlide(curr.text, next.text)) {
      curr.dropped = true;
      curr.reason = 'Build-up slide (konten termuat di slide berikutnya)';
      report.droppedBuildUpPages += 1;
    }
  }

  const finalPages: CleanedPageResult[] = currentPages.map((p) => {
    const clean = p.dropped ? '' : normalizeText(p.text);
    const cTokens = estimateTokens(clean);
    report.cleanTokens += cTokens;
    return {
      index: p.index,
      rawText: p.raw,
      cleanText: clean,
      rawTokens: estimateTokens(p.raw),
      cleanTokens: cTokens,
      dropped: p.dropped,
      dropReason: p.reason || undefined,
    };
  });

  return {
    pages: finalPages,
    rawTokens: report.rawTokens,
    cleanTokens: report.cleanTokens,
    report,
  };
}

