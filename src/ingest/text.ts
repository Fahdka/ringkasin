import { INGEST_LIMITS } from '../config/limits';
import { estimateTokens } from '../lib/tokens';
import { normalizeText } from './clean';
import type { ParsedDocument, ParsedPage } from './types';

/**
 * TXT / MD / pasted text parser:
 * - Read as UTF-8
 * - Split into pages of ~3,000 characters at paragraph boundaries so page toggles stay useful.
 */
export function parseTextContent(rawContent: string, fileName: string): ParsedDocument {
  const normalized = normalizeText(rawContent);
  if (!normalized) {
    return {
      name: fileName,
      pageCount: 1,
      rawTokens: 0,
      pages: [
        {
          index: 1,
          rawText: '',
          cleanText: '',
          needsVision: true,
          tokens: 0,
        },
      ],
    };
  }

  const targetChars = INGEST_LIMITS.textPageChars; // ~3000 chars
  const paragraphs = normalized.split(/\n\s*\n/);
  const pagesText: string[] = [];
  let currentBuffer: string[] = [];
  let currentLength = 0;

  for (const p of paragraphs) {
    if (currentLength + p.length > targetChars && currentBuffer.length > 0) {
      pagesText.push(currentBuffer.join('\n\n'));
      currentBuffer = [p];
      currentLength = p.length;
    } else {
      currentBuffer.push(p);
      currentLength += p.length;
    }
  }

  if (currentBuffer.length > 0) {
    pagesText.push(currentBuffer.join('\n\n'));
  }

  const pages: ParsedPage[] = [];
  let totalRawTokens = 0;

  for (let i = 0; i < pagesText.length; i++) {
    const text = pagesText[i]!;
    const clean = normalizeText(text);
    const tokens = estimateTokens(text);
    totalRawTokens += tokens;

    pages.push({
      index: i + 1,
      rawText: text,
      cleanText: clean,
      needsVision: clean.trim().length < INGEST_LIMITS.visionMinChars,
      tokens,
    });
  }

  return {
    name: fileName,
    pageCount: pages.length,
    pages,
    rawTokens: totalRawTokens,
  };
}

