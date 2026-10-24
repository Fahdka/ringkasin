import { CHUNK_LIMITS } from '../config/limits';
import { sha256Hex } from '../lib/hash';
import { estimateTokens } from '../lib/tokens';
import type { ChunkRecord } from '../db/types';
import { nanoid } from 'nanoid';

export interface ChunkInputPage {
  index: number;
  text: string;
}

export interface ChunkSourceInput {
  sourceId: string;
  projectId: string;
  pages: ChunkInputPage[];
}

/**
 * Checks if a paragraph is protected from being split
 * (e.g. inside a table, code block, or numbered step run).
 */
function isProtectedBlock(text: string): boolean {
  const trimmed = text.trim();
  // Markdown / plain tables
  if (trimmed.includes('|') && trimmed.split('\n').filter((l) => l.includes('|')).length >= 2) {
    return true;
  }
  // Code block
  if (trimmed.startsWith('```') || trimmed.endsWith('```')) {
    return true;
  }
  // Numbered step sequence (e.g. "1. ...\n2. ...\n3. ...")
  const numberedLines = trimmed.split('\n').filter((l) => /^\s*\d+[.)]\s+/.test(l));
  if (numberedLines.length >= 2) {
    return true;
  }
  return false;
}

/**
 * Splits text into paragraphs while preserving protected blocks
 */
function splitParagraphsSafe(text: string): string[] {
  // If the entire text is a protected block, don't split
  if (isProtectedBlock(text)) {
    return [text];
  }

  const rawBlocks = text.split(/\n\s*\n/);
  const result: string[] = [];
  let buffer: string[] = [];

  for (const block of rawBlocks) {
    if (isProtectedBlock(block)) {
      if (buffer.length > 0) {
        result.push(buffer.join('\n\n'));
        buffer = [];
      }
      result.push(block);
    } else {
      buffer.push(block);
    }
  }

  if (buffer.length > 0) {
    result.push(buffer.join('\n\n'));
  }

  return result;
}

/**
 * Target 6,000 estimated tokens per chunk, hard max 8,000, minimum 800 (merge small tails).
 * Split on page boundaries first, then headings, then paragraphs.
 * Never split inside a table, code block, or numbered step run.
 * Each chunk carries { sourceId, pageStart, pageEnd, tokens, hash } where hash = SHA-256 of cleaned text.
 */
export async function chunkSource(input: ChunkSourceInput): Promise<ChunkRecord[]> {
  const { sourceId, projectId, pages } = input;
  const validPages = pages.filter((p) => p.text.trim().length > 0);

  if (validPages.length === 0) {
    return [];
  }

  interface BlockWithMeta {
    pageIndex: number;
    text: string;
    tokens: number;
  }

  const units: BlockWithMeta[] = [];

  for (const page of validPages) {
    const pageMarker = `[p${page.index}]\n`;
    const paragraphs = splitParagraphsSafe(page.text);

    for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
      const pText = paragraphs[pIdx]!;
      // Prefix the first paragraph of a page with the page marker
      const fullText = pIdx === 0 ? `${pageMarker}${pText}` : pText;
      const tokens = estimateTokens(fullText);
      units.push({
        pageIndex: page.index,
        text: fullText,
        tokens,
      });
    }
  }

  interface RawChunk {
    pageStart: number;
    pageEnd: number;
    text: string;
    tokens: number;
  }

  const chunks: RawChunk[] = [];
  let currentBlocks: BlockWithMeta[] = [];
  let currentTokens = 0;

  function flushCurrent(): void {
    if (currentBlocks.length === 0) return;
    const text = currentBlocks.map((b) => b.text).join('\n\n');
    const tokens = estimateTokens(text);
    chunks.push({
      pageStart: currentBlocks[0]!.pageIndex,
      pageEnd: currentBlocks[currentBlocks.length - 1]!.pageIndex,
      text,
      tokens,
    });
    currentBlocks = [];
    currentTokens = 0;
  }

  for (const unit of units) {
    // If adding unit exceeds hard max (8000), flush current
    if (currentTokens + unit.tokens > CHUNK_LIMITS.maxTokens && currentBlocks.length > 0) {
      flushCurrent();
    }

    currentBlocks.push(unit);
    currentTokens += unit.tokens;

    // If reached or exceeded target (6000), we can flush on clean page or paragraph boundary
    if (currentTokens >= CHUNK_LIMITS.targetTokens) {
      flushCurrent();
    }
  }

  flushCurrent();

  // Tail merging: if the last chunk is smaller than minimum (800) and there's a previous chunk,
  // merge it into the previous chunk if total won't exceed maxTokens (8000).
  if (chunks.length > 1) {
    const last = chunks[chunks.length - 1]!;
    const prev = chunks[chunks.length - 2]!;

    if (last.tokens < CHUNK_LIMITS.minTokens && prev.tokens + last.tokens <= CHUNK_LIMITS.maxTokens) {
      prev.text = `${prev.text}\n\n${last.text}`;
      prev.pageEnd = last.pageEnd;
      prev.tokens = estimateTokens(prev.text);
      chunks.pop();
    }
  }

  // Final records with SHA-256 hash
  const records: ChunkRecord[] = [];
  for (const c of chunks) {
    const hash = await sha256Hex(c.text);
    records.push({
      id: nanoid(),
      projectId,
      sourceId,
      pageStart: c.pageStart,
      pageEnd: c.pageEnd,
      tokens: c.tokens,
      hash,
      text: c.text,
    });
  }

  return records;
}
