import { INGEST_LIMITS } from '../config/limits';
import { formatBytes } from '../lib/format';
import type { SourceKind } from '../db/types';
import { parseDocx } from './docx';
import { processImage, type ImageProcessingOptions } from './image';
import { parsePdf } from './pdf';
import { parsePptx } from './pptx';
import { parseTextContent } from './text';
import type { ParsedDocument } from './types';

export interface RouteFileResult {
  kind: SourceKind;
  document: ParsedDocument;
  imageBuffer?: ArrayBuffer;
}

export function detectSourceKind(fileName: string, mimeType: string): SourceKind {
  const lowerName = fileName.toLowerCase();
  const lowerMime = mimeType.toLowerCase();

  if (lowerName.endsWith('.pdf') || lowerMime === 'application/pdf') {
    return 'pdf';
  }
  if (
    lowerName.endsWith('.docx') ||
    lowerMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return 'docx';
  }
  if (
    lowerName.endsWith('.pptx') ||
    lowerMime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ) {
    return 'pptx';
  }
  if (
    lowerName.endsWith('.txt') ||
    lowerName.endsWith('.md') ||
    lowerMime.startsWith('text/')
  ) {
    return 'text';
  }
  if (
    lowerName.endsWith('.png') ||
    lowerName.endsWith('.jpg') ||
    lowerName.endsWith('.jpeg') ||
    lowerName.endsWith('.webp') ||
    lowerMime.startsWith('image/')
  ) {
    return 'image';
  }

  throw new Error(
    `Format berkas "${fileName}" tidak didukung. Harap gunakan PDF, DOCX, PPTX, TXT, MD, atau gambar (PNG/JPG/WEBP).`,
  );
}

export function validateFileSize(sizeBytes: number, kind: SourceKind, fileName: string): void {
  const maxBytes =
    kind === 'image' ? INGEST_LIMITS.maxImageSizeBytes : INGEST_LIMITS.maxDocSizeBytes;

  if (sizeBytes > maxBytes) {
    throw new Error(
      `Ukuran berkas "${fileName}" (${formatBytes(sizeBytes)}) melebihi batas maksimum ${formatBytes(maxBytes)}.`,
    );
  }
}

/**
 * Routes and parses a file based on its extension and MIME type.
 */
export async function routeAndParseFile(
  buffer: ArrayBuffer,
  fileName: string,
  mimeType: string,
  imageOptions?: ImageProcessingOptions,
  onProgress?: (current: number, total: number) => void,
): Promise<RouteFileResult> {
  const kind = detectSourceKind(fileName, mimeType);
  validateFileSize(buffer.byteLength, kind, fileName);

  switch (kind) {
    case 'pdf': {
      const document = await parsePdf(buffer, fileName, onProgress);
      return { kind, document };
    }
    case 'docx': {
      const document = await parseDocx(buffer, fileName);
      return { kind, document };
    }
    case 'pptx': {
      const document = await parsePptx(buffer, fileName);
      return { kind, document };
    }
    case 'text': {
      const textDecoder = new TextDecoder('utf-8');
      const text = textDecoder.decode(buffer);
      const document = parseTextContent(text, fileName);
      return { kind, document };
    }
    case 'image': {
      const { document, jpegBuffer } = await processImage(buffer, fileName, mimeType, imageOptions);
      return { kind, document, imageBuffer: jpegBuffer };
    }
  }
}

