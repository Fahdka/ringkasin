import { OUTPUT_CAPS } from '../../config/limits';
import { pagesRepo, sourcesRepo, tasksRepo } from '../../db/repos';
import type { PageRecord } from '../../db/types';
import { renderPdfPageToJpeg } from '../../ingest/pdf';
import { recomputeSourcePipelines } from '../../ui/sources/ingestPipeline';
import { VISION_SYSTEM } from '../prompts';
import { ProviderError, type AIProvider, type Usage } from '../provider';

export const MISSING_PDF_BUFFER_MESSAGE =
  'Berkas PDF asli tidak tersimpan. Hapus lalu unggah ulang berkas ini, atau matikan halaman ini.';

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    chunks.push(String.fromCharCode(...slice));
  }
  return btoa(chunks.join(''));
}

export interface VisionPageTaskArgs {
  page: PageRecord;
  model: string;
  provider: AIProvider;
  signal?: AbortSignal;
  renderPdfPage?: (buffer: ArrayBuffer, pageIndex: number) => Promise<ArrayBuffer>;
}

export interface VisionPageTaskResult {
  pageId: string;
  sourceId: string;
  visionText: string;
  usage: Usage;
}

/**
 * Ensures a vision-routed page has a rendered JPEG ArrayBuffer (rendering on demand
 * from the stored PDF `fileBuffer` if needed, even after a browser refresh), calls
 * the vision model, and persists `visionText` to Dexie `pages`.
 */
export async function runVisionForPage(args: VisionPageTaskArgs): Promise<VisionPageTaskResult> {
  const { page, model, provider, signal } = args;
  const renderFn = args.renderPdfPage ?? renderPdfPageToJpeg;

  let imageBuffer = page.image;
  if (!imageBuffer || imageBuffer.byteLength === 0) {
    const source = await sourcesRepo.get(page.sourceId);
    if (source?.kind === 'pdf' && source.fileBuffer && source.fileBuffer.byteLength > 0) {
      imageBuffer = await renderFn(source.fileBuffer, page.index);
      await pagesRepo.put({
        ...page,
        image: imageBuffer,
      });
    } else {
      throw new ProviderError('invalid_output', MISSING_PDF_BUFFER_MESSAGE);
    }
  }

  const base64 = arrayBufferToBase64(imageBuffer);
  const source = await sourcesRepo.get(page.sourceId);
  const mime = source?.kind === 'image' && source.mime ? source.mime : 'image/jpeg';

  const result = await provider.generateText({
    model,
    system: VISION_SYSTEM,
    parts: [
      { kind: 'image', mime, base64 },
      {
        kind: 'text',
        text: `Transkripsikan halaman ${page.index} dari sumber "${source?.name ?? page.sourceId}".`,
      },
    ],
    maxOutputTokens: OUTPUT_CAPS.mapTokens,
    temperature: 0.1,
    signal,
  });

  const visionText = result.text.trim();
  const latestPage = (await pagesRepo.get(page.id)) ?? page;
  await pagesRepo.put({
    ...latestPage,
    image: imageBuffer,
    visionText,
  });

  return {
    pageId: page.id,
    sourceId: page.sourceId,
    visionText,
    usage: result.usage,
  };
}

/**
 * Re-runs clean, dedup, and chunking for all sources that received new vision transcriptions.
 */
export async function rejoinVisionSourcesToChunks(
  projectId: string,
  sourceIds: Iterable<string>,
): Promise<void> {
  const uniqueIds = new Set(sourceIds);
  for (const sourceId of uniqueIds) {
    await recomputeSourcePipelines(sourceId, projectId);
  }
}

/**
 * Disables a vision page (`enabled = false`), transitions its task to `skipped`,
 * and recomputes the source's cleaning/chunking pipeline.
 */
export async function disableVisionPageAndSkipTask(
  taskId: string,
  pageId: string,
): Promise<void> {
  const page = await pagesRepo.get(pageId);
  if (page) {
    await pagesRepo.setEnabled(pageId, false);
  }
  await tasksRepo.setStatus(taskId, 'skipped');
  if (page) {
    await recomputeSourcePipelines(page.sourceId, page.projectId);
  }
}

