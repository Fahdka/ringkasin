import { nanoid } from 'nanoid';
import { INGEST_LIMITS } from '../../config/limits';
import { db } from '../../db/db';
import { chunksRepo, pagesRepo, projectsRepo, settingsRepo, sourcesRepo } from '../../db/repos';
import type { PageRecord, SourceRecord } from '../../db/types';
import { cleanSource } from '../../ingest/clean';
import { dedupParagraphs, type DedupItem } from '../../ingest/dedup';
import { chunkSource } from '../../ingest/chunk';
import { routeAndParseFile } from '../../ingest/router';
import { useUIStore } from '../../state/ui';

export async function getOrCreateDefaultProject(): Promise<string> {
  const recent = await projectsRepo.listRecent();
  if (recent.length > 0 && recent[0]) {
    return recent[0].id;
  }

  const newProject = {
    id: nanoid(),
    name: 'Ringkasan Baru',
    courseName: 'Mata Kuliah',
    presetId: 'kisi_kisi' as const,
    outputLang: 'id' as const,
    density: 'seimbang' as const,
    customInstructions: '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  await projectsRepo.put(newProject);
  return newProject.id;
}

/**
 * Re-runs cleaning, dedup, and chunking reactively for a source from its stored pages
 * without re-parsing the original raw document.
 */
export async function recomputeSourcePipelines(sourceId: string, projectId: string): Promise<void> {
  const pages = await pagesRepo.listBySource(sourceId);
  if (pages.length === 0) return;

  const dropBibliography = await settingsRepo.getOr('dropBibliography', true);

  // Filter only enabled pages for cleaning & chunking
  const activePages = pages.filter((p) => p.enabled);

  const cleanResult = cleanSource(
    activePages.map((p) => ({
      index: p.index,
      text: p.visionText && p.visionText.trim().length > 0 ? p.visionText : p.rawText,
    })),
    { dropBibliography },
  );

  // Update cleanText and token counts on active pages
  const updatedPages: PageRecord[] = pages.map((page) => {
    if (!page.enabled) {
      return { ...page, cleanText: '', tokens: 0 };
    }
    const match = cleanResult.pages.find((cp) => cp.index === page.index);
    if (match) {
      return {
        ...page,
        cleanText: match.cleanText,
        tokens: match.cleanTokens,
        needsVision: page.visionMarked ? true : match.cleanText.length < 40,
      };
    }
    return page;
  });

  await pagesRepo.replaceForSource(sourceId, updatedPages);

  // Deduplicate active cleaned pages
  const dedupItems: DedupItem[] = [];
  for (const page of updatedPages) {
    if (!page.enabled || page.cleanText.length === 0) continue;
    const paras = page.cleanText.split(/\n\s*\n/).filter((t) => t.trim().length > 0);
    paras.forEach((pText, pIdx) => {
      dedupItems.push({
        ref: `s:${sourceId}-p:${page.index}-para:${pIdx + 1}`,
        text: pText,
        sourceId,
        pageIndex: page.index,
      });
    });
  }

  const dedupResult = dedupParagraphs(dedupItems);

  // Group deduplicated paragraphs back per page for chunking
  const pageParasMap = new Map<number, string[]>();
  for (const kept of dedupResult.kept) {
    let arr = pageParasMap.get(kept.pageIndex);
    if (!arr) {
      arr = [];
      pageParasMap.set(kept.pageIndex, arr);
    }
    arr.push(kept.text);
  }

  const chunkInputPages = Array.from(pageParasMap.entries())
    .sort(([a], [b]) => a - b)
    .map(([index, paras]) => ({
      index,
      text: paras.join('\n\n'),
    }));

  const chunks = await chunkSource({
    sourceId,
    projectId,
    pages: chunkInputPages,
  });

  await chunksRepo.replaceForSource(sourceId, chunks);

  // Update source record tokens and report (and self-heal legacy 0 B sizeBytes if needed)
  const currentSource = await sourcesRepo.get(sourceId);
  if (currentSource) {
    const rawTokens = pages.reduce((sum, p) => sum + (p.enabled ? p.tokens : 0), 0);
    const cleanTokens = cleanResult.cleanTokens;
    const repairedSizeBytes =
      currentSource.sizeBytes > 0
        ? currentSource.sizeBytes
        : (currentSource.fileBuffer?.byteLength ??
            pages.reduce((sum, p) => sum + (p.image?.byteLength ?? p.rawText.length), 0));

    await sourcesRepo.put({
      ...currentSource,
      sizeBytes: repairedSizeBytes,
      rawTokens,
      cleanTokens,
      report: {
        ...cleanResult.report,
        dedup: dedupResult.report,
      },
    });
  }

  await projectsRepo.touch(projectId);
}

/**
 * Ingests a new file into the database, executes clean/dedup/chunk, and persists immediately.
 */
export async function ingestFile(
  file: File | { name: string; buffer: ArrayBuffer; mimeType: string; size?: number },
  projectId: string,
  onProgress?: (curr: number, total: number) => void,
  maxStoredPdfBufferBytes: number = INGEST_LIMITS.maxStoredPdfBufferBytes,
): Promise<string> {
  const fileName = file.name;
  const mimeType = 'type' in file ? file.type : file.mimeType;
  const rawBuffer = 'arrayBuffer' in file ? await file.arrayBuffer() : file.buffer;
  const rawByteLength = rawBuffer.byteLength;
  const fileSize =
    'size' in file && typeof file.size === 'number' && file.size > 0
      ? file.size
      : rawByteLength;
  const preservedPdfBuffer = rawBuffer.slice(0);

  const imageGrayscale = await settingsRepo.getOr('imageGrayscale', false);
  const imageBoostContrast = await settingsRepo.getOr('imageBoostContrast', false);

  const { kind, document, imageBuffer } = await routeAndParseFile(
    rawBuffer.slice(0),
    fileName,
    mimeType,
    { grayscale: imageGrayscale, boostContrast: imageBoostContrast },
    onProgress,
  );

  const sourceId = nanoid();
  const existingSources = await sourcesRepo.listByProject(projectId);
  const order = existingSources.length;

  const canStorePdfBuffer = kind === 'pdf' && fileSize <= maxStoredPdfBufferBytes;
  if (kind === 'pdf' && !canStorePdfBuffer) {
    useUIStore
      .getState()
      .setIngestNotice(
        `Berkas "${fileName}" melebihi batas penyimpanan lokal (25 MB). Fitur Vision tidak tersedia untuk berkas ini setelah sesi berakhir.`,
      );
  }

  const sourceRecord: SourceRecord = {
    id: sourceId,
    projectId,
    name: fileName,
    kind,
    mime: mimeType,
    sizeBytes: fileSize,
    enabled: true,
    order,
    pageCount: document.pageCount,
    rawTokens: document.rawTokens,
    cleanTokens: document.rawTokens,
    ...(canStorePdfBuffer ? { fileBuffer: preservedPdfBuffer } : {}),
    createdAt: Date.now(),
  };

  const pageRecords: PageRecord[] = document.pages.map((p) => ({
    id: nanoid(),
    sourceId,
    projectId,
    index: p.index,
    rawText: p.rawText,
    cleanText: p.cleanText,
    enabled: true,
    needsVision: p.needsVision,
    visionMarked: p.needsVision,
    image: p.image || (imageBuffer && p.index === 1 ? imageBuffer : undefined),
    tokens: p.tokens,
  }));

  try {
    await db.transaction('rw', [db.sources, db.pages], async () => {
      await sourcesRepo.put(sourceRecord);
      await pagesRepo.bulkPut(pageRecords);
    });
  } catch (err: unknown) {
    const innerName =
      typeof err === 'object' && err !== null && 'inner' in err
        ? (err as { inner?: { name?: string } }).inner?.name
        : undefined;
    const isQuota =
      (err instanceof Error &&
        (err.name === 'QuotaExceededError' || err.message.includes('QuotaExceededError'))) ||
      innerName === 'QuotaExceededError';
    if (isQuota) {
      throw new Error(
        'Penyimpanan peramban penuh (QuotaExceededError). Hapus berkas atau proyek lama untuk mengosongkan ruang.',
        { cause: err },
      );
    }
    throw err;
  }

  await recomputeSourcePipelines(sourceId, projectId);

  return sourceId;
}

/**
 * Ingests pasted text as a new source.
 */
export async function ingestPastedText(
  text: string,
  title: string,
  projectId: string,
): Promise<string> {
  const encoder = new TextEncoder();
  const buffer = encoder.encode(text).buffer;
  const fileName = title.trim().endsWith('.txt') ? title.trim() : `${title.trim() || 'Teks Tempelan'}.txt`;

  return ingestFile(
    {
      name: fileName,
      buffer,
      mimeType: 'text/plain',
    },
    projectId,
  );
}
