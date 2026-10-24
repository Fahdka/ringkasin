import * as pdfjsLib from 'pdfjs-dist';
// Use the official standard pdf.worker via Vite ?url import
import pdfjsWorkerUrl from 'pdfjs-dist/build/pdf.worker.mjs?url';
import { INGEST_LIMITS } from '../config/limits';
import { estimateTokens } from '../lib/tokens';
import { normalizeText } from './clean';
import { yieldEventLoop, type ParsedDocument, type ParsedPage } from './types';

// Polyfill TC39 Map.prototype.getOrInsertComputed required by pdfjs-dist 6.x page.render()
if (
  typeof (Map.prototype as unknown as { getOrInsertComputed?: unknown }).getOrInsertComputed !==
  'function'
) {
  Object.defineProperty(Map.prototype, 'getOrInsertComputed', {
    value: function <K, V>(this: Map<K, V>, key: K, callbackfn: (key: K) => V): V {
      if (this.has(key)) {
        return this.get(key) as V;
      }
      const computed = callbackfn(key);
      this.set(key, computed);
      return computed;
    },
    configurable: true,
    writable: true,
  });
}

// Set worker source
if (typeof window !== 'undefined' && pdfjsLib.GlobalWorkerOptions && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
  try {
    pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;
  } catch {
    // ignore
  }
}

interface TextItemWithPos {
  str: string;
  x: number;
  y: number;
  height: number;
}

/**
 * Reconstructs lines from text items sorted by Y (descending) and X (ascending).
 */
export function reconstructPdfLines(items: TextItemWithPos[]): string {
  if (items.length === 0) return '';

  // Sort by Y descending (top of page first), then by X ascending (left to right)
  // Use a small epsilon threshold for Y grouping (approx line height / 2)
  const lineTolerance = 4;
  const sorted = [...items].sort((a, b) => {
    if (Math.abs(a.y - b.y) <= lineTolerance) {
      return a.x - b.x;
    }
    return b.y - a.y; // Higher Y coordinate in PDF is higher up on the page
  });

  const lines: string[] = [];
  let currentLine: string[] = [];
  let currentY = sorted[0]!.y;

  for (const item of sorted) {
    if (Math.abs(item.y - currentY) > lineTolerance) {
      if (currentLine.length > 0) {
        lines.push(currentLine.join(' '));
      }
      currentLine = [item.str];
      currentY = item.y;
    } else {
      currentLine.push(item.str);
    }
  }

  if (currentLine.length > 0) {
    lines.push(currentLine.join(' '));
  }

  return lines.join('\n');
}

/**
 * Parses a PDF buffer page-by-page.
 * Yields to the event loop every 5 pages.
 * Calls page.cleanup() after each.
 */
export async function parsePdf(
  buffer: ArrayBuffer,
  fileName: string,
  onProgress?: (current: number, total: number) => void,
): Promise<ParsedDocument> {
  // Always pass a sliced copy so pdfjs worker transfer never detaches the caller's ArrayBuffer
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer.slice(0)),
    useSystemFonts: true,
    disableFontFace: true,
  });

  const pdfDoc = await loadingTask.promise;
  const numPages = pdfDoc.numPages;
  const pages: ParsedPage[] = [];
  let totalRawTokens = 0;

  for (let i = 1; i <= numPages; i++) {
    const page = await pdfDoc.getPage(i);
    const textContent = await page.getTextContent();

    const items: TextItemWithPos[] = [];
    for (const item of textContent.items) {
      if ('str' in item && typeof item.str === 'string') {
        const transform = item.transform; // [scaleX, skewY, skewX, scaleY, tx, ty]
        const x = transform[4] ?? 0;
        const y = transform[5] ?? 0;
        items.push({
          str: item.str,
          x,
          y,
          height: item.height || 10,
        });
      }
    }

    const rawText = reconstructPdfLines(items);
    const clean = normalizeText(rawText);
    const tokens = estimateTokens(rawText);
    totalRawTokens += tokens;

    // A page is needsVision = true when cleaned text is under 40 characters
    const needsVision = clean.trim().length < INGEST_LIMITS.visionMinChars;

    pages.push({
      index: i,
      rawText,
      cleanText: clean,
      needsVision,
      tokens,
    });

    page.cleanup();

    if (onProgress) {
      onProgress(i, numPages);
    }

    // Yield to the event loop every 5 pages
    if (i % INGEST_LIMITS.pdfYieldEveryPages === 0) {
      await yieldEventLoop();
    }
  }

  return {
    name: fileName,
    pageCount: numPages,
    pages,
    rawTokens: totalRawTokens,
  };
}

/**
 * Renders a specific PDF page to canvas on-demand (max width 1600px, JPEG quality 0.8)
 * and returns the JPEG as an ArrayBuffer.
 */
export async function renderPdfPageToJpeg(buffer: ArrayBuffer, pageIndex: number): Promise<ArrayBuffer> {
  // Always pass a sliced copy so repeated page renders never detach the stored PDF ArrayBuffer
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer.slice(0)),
    useSystemFonts: true,
    disableFontFace: true,
  });
  const pdfDoc = await loadingTask.promise;
  const page = await pdfDoc.getPage(pageIndex);

  const initialViewport = page.getViewport({ scale: 1.0 });
  const maxWidth = INGEST_LIMITS.imageMaxWidth; // 1600px
  const scale = initialViewport.width > maxWidth ? maxWidth / initialViewport.width : 1.0;
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const ctx = canvas.getContext('2d');

  if (!ctx) {
    page.cleanup();
    throw new Error('Gagal menginisialisasi canvas untuk render PDF.');
  }

  // Render white background first (PDF can be transparent)
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport, canvas }).promise;

  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((b) => resolve(b), 'image/jpeg', INGEST_LIMITS.pdfPageJpegQuality);
  });

  page.cleanup();

  if (!blob) {
    throw new Error('Gagal mengekspor render halaman PDF ke JPEG.');
  }

  return blob.arrayBuffer();
}
