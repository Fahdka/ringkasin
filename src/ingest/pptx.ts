import JSZip from 'jszip';
import { INGEST_LIMITS } from '../config/limits';
import { estimateTokens } from '../lib/tokens';
import { normalizeText } from './clean';
import type { ParsedDocument, ParsedPage } from './types';

/**
 * Extracts all a:t text inside each a:p as one line.
 */
function extractSlideTextFromXml(xmlDoc: Document): string {
  const paragraphs = xmlDoc.getElementsByTagName('a:p');
  const lines: string[] = [];

  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i]!;
    const textNodes = p.getElementsByTagName('a:t');
    const parts: string[] = [];
    for (let j = 0; j < textNodes.length; j++) {
      parts.push(textNodes[j]?.textContent || '');
    }
    const line = parts.join('').trim();
    if (line.length > 0) {
      lines.push(line);
    }
  }

  return lines.join('\n');
}

/**
 * PPTX parser:
 * - Orders slides numerically by file name (e.g. slide1.xml, slide2.xml, slide10.xml)
 * - Extracts all a:t text in each a:p as one line
 * - Appends notes from notesSlides under a [Catatan] marker
 * - One slide = one page
 */
export async function parsePptx(buffer: ArrayBuffer, fileName: string): Promise<ParsedDocument> {
  const zip = await JSZip.loadAsync(buffer);
  const parser = new DOMParser();

  // Find all slide files: ppt/slides/slide<number>.xml
  const slideFiles: { name: string; num: number; file: JSZip.JSZipObject }[] = [];
  zip.forEach((path, file) => {
    const match = path.match(/^ppt\/slides\/slide(\d+)\.xml$/i);
    if (match && match[1]) {
      slideFiles.push({
        name: path,
        num: parseInt(match[1], 10),
        file,
      });
    }
  });

  // Sort numerically!
  slideFiles.sort((a, b) => a.num - b.num);

  const pages: ParsedPage[] = [];
  let totalRawTokens = 0;

  for (let idx = 0; idx < slideFiles.length; idx++) {
    const slideItem = slideFiles[idx]!;
    const slideXmlStr = await slideItem.file.async('text');
    const slideXml = parser.parseFromString(slideXmlStr, 'application/xml');

    let slideText = extractSlideTextFromXml(slideXml);

    // Look for corresponding notes slide if present: ppt/notesSlides/notesSlide<number>.xml
    const notesPath = `ppt/notesSlides/notesSlide${slideItem.num}.xml`;
    const notesFile = zip.file(notesPath);
    if (notesFile) {
      const notesXmlStr = await notesFile.async('text');
      const notesXml = parser.parseFromString(notesXmlStr, 'application/xml');
      const notesText = extractSlideTextFromXml(notesXml);
      if (notesText.trim().length > 0) {
        slideText = `${slideText}\n\n[Catatan]\n${notesText}`;
      }
    }

    const clean = normalizeText(slideText);
    const tokens = estimateTokens(slideText);
    totalRawTokens += tokens;

    const needsVision = clean.trim().length < INGEST_LIMITS.visionMinChars;

    pages.push({
      index: idx + 1,
      rawText: slideText,
      cleanText: clean,
      needsVision,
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

