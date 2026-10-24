import mammoth from 'mammoth';
import { INGEST_LIMITS } from '../config/limits';
import { estimateTokens } from '../lib/tokens';
import { normalizeText } from './clean';
import type { ParsedDocument } from './types';

/**
 * DOCX parser using mammoth (browser build).
 * extractRawText({ arrayBuffer }). Treat blank-line-separated blocks as paragraphs.
 * A DOCX has one logical "page".
 */
// In browser environments and tests, mammoth accepts { arrayBuffer } directly,
// but in node/hybrid environments mammoth.extractRawText also supports Buffer or mammoth.browser
export async function parseDocx(buffer: ArrayBuffer, fileName: string): Promise<ParsedDocument> {
  // Pass both arrayBuffer and buffer (Node Buffer fallback) so it works in both environments
  const options = {
    arrayBuffer: buffer,
    buffer: typeof Buffer !== 'undefined' ? Buffer.from(buffer) : buffer,
  };
  const result = await mammoth.extractRawText(options as unknown as { arrayBuffer: ArrayBuffer });
  const rawText = result.value || '';
  const clean = normalizeText(rawText);
  const tokens = estimateTokens(rawText);

  const needsVision = clean.trim().length < INGEST_LIMITS.visionMinChars;

  return {
    name: fileName,
    pageCount: 1,
    rawTokens: tokens,
    pages: [
      {
        index: 1,
        rawText,
        cleanText: clean,
        needsVision,
        tokens,
      },
    ],
  };
}
