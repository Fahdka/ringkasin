import { INGEST_LIMITS } from '../config/limits';
import type { ParsedDocument } from './types';

export interface ImageProcessingOptions {
  grayscale?: boolean;
  boostContrast?: boolean;
}

/**
 * Resizes an image file/blob to max width 1600px, exports JPEG 0.82.
 * Optional: grayscale, boostContrast (both default OFF).
 * Always routed to vision.
 */
export async function processImage(
  buffer: ArrayBuffer,
  fileName: string,
  mimeType: string,
  options: ImageProcessingOptions = { grayscale: false, boostContrast: false },
): Promise<{ document: ParsedDocument; jpegBuffer: ArrayBuffer }> {
  const blob = new Blob([buffer], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);

  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('Gagal memuat berkas gambar.'));
    img.src = objectUrl;
  });

  URL.revokeObjectURL(objectUrl);

  const maxWidth = INGEST_LIMITS.imageMaxWidth; // 1600px
  let targetWidth = img.width;
  let targetHeight = img.height;

  if (targetWidth > maxWidth) {
    targetHeight = Math.round((maxWidth / targetWidth) * targetHeight);
    targetWidth = maxWidth;
  }

  const canvas = window.document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');

  if (!ctx) {
    throw new Error('Gagal membuat konteks canvas untuk gambar.');
  }

  // Draw background white
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetWidth, targetHeight);

  // Apply filters if enabled
  const filters: string[] = [];
  if (options.grayscale) {
    filters.push('grayscale(100%)');
  }
  if (options.boostContrast) {
    filters.push('contrast(140%) brightness(105%)');
  }
  if (filters.length > 0) {
    ctx.filter = filters.join(' ');
  }

  ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

  const outputBlob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((b: Blob | null) => resolve(b), 'image/jpeg', INGEST_LIMITS.photoJpegQuality);
  });

  if (!outputBlob) {
    throw new Error('Gagal mengekspor gambar yang diproses ke JPEG.');
  }

  const jpegBuffer = await outputBlob.arrayBuffer();

  const docResult: ParsedDocument = {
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
        image: jpegBuffer,
      },
    ],
  };

  return { document: docResult, jpegBuffer };
}
