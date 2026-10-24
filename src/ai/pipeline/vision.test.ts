import 'fake-indexeddb/auto';
import { PDFDocument } from 'pdf-lib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INGEST_LIMITS } from '../../config/limits';
import { db } from '../../db/db';
import { chunksRepo, pagesRepo, sourcesRepo, tasksRepo } from '../../db/repos';
import { renderPdfPageToJpeg } from '../../ingest/pdf';
import { useUIStore } from '../../state/ui';
import {
  getOrCreateDefaultProject,
  ingestFile,
} from '../../ui/sources/ingestPipeline';
import { FakeProvider } from '../fake';
import { withRetry } from '../retry';
import {
  disableVisionPageAndSkipTask,
  MISSING_PDF_BUFFER_MESSAGE,
  rejoinVisionSourcesToChunks,
  runVisionForPage,
} from './vision';

async function createTwoPageFixturePdf(): Promise<ArrayBuffer> {
  const pdfDoc = await PDFDocument.create();

  // Page 1: plenty of text (>= 40 chars -> needsVision = false)
  const page1 = pdfDoc.addPage([600, 800]);
  page1.drawText(
    'Bab 1: Pengantar Struktur Data dan Algoritma Pemrograman Dasar untuk Mahasiswa Ilmu Komputer.',
    { x: 50, y: 700, size: 12 },
  );

  // Page 2: scanned diagram slide with < 40 chars -> needsVision = true
  const page2 = pdfDoc.addPage([600, 800]);
  page2.drawText('Slide Diagram', { x: 50, y: 700, size: 12 });

  const bytes = await pdfDoc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

describe('Vision PDF pathway across upload and simulated browser refresh', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();

    // Provide 2D canvas context + toBlob in happy-dom so renderPdfPageToJpeg runs real pdfjs getDocument + page.render
    const baseCtx: Record<string, unknown> = {
      fillStyle: '#ffffff',
      strokeStyle: '#000000',
      lineWidth: 1,
      font: '12px sans-serif',
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      measureText: () => ({ width: 10 }),
      createImageData: () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 }),
      getImageData: () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 }),
      canvas: document.createElement('canvas'),
    };
    const proxyCtx = new Proxy(baseCtx, {
      get(target, prop: string) {
        if (prop in target) return target[prop];
        return vi.fn();
      },
      set(target, prop: string, value: unknown) {
        target[prop] = value;
        return true;
      },
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      proxyCtx as unknown as RenderingContext,
    );

    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => {
      const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
      cb(new Blob([fakeJpeg], { type: 'image/jpeg' }));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('retains non-detached PDF fileBuffer in Dexie and renders needsVision page after simulated refresh', async () => {
    const projectId = await getOrCreateDefaultProject();
    const pdfBuffer = await createTwoPageFixturePdf();

    const sourceId = await ingestFile(
      {
        name: 'materi-kuliah.pdf',
        buffer: pdfBuffer,
        mimeType: 'application/pdf',
      },
      projectId,
    );

    // Simulate browser refresh: discard in-memory references and read back from IndexedDB
    const storedSource = await sourcesRepo.get(sourceId);
    expect(storedSource).toBeDefined();
    expect(storedSource?.fileBuffer).toBeInstanceOf(ArrayBuffer);
    expect(storedSource?.fileBuffer?.byteLength).toBeGreaterThan(100);

    const storedPages = await pagesRepo.listBySource(sourceId);
    expect(storedPages).toHaveLength(2);
    expect(storedPages[0]?.needsVision).toBe(false);
    expect(storedPages[1]?.needsVision).toBe(true);

    // Render page 2 directly via renderPdfPageToJpeg twice to prove fileBuffer is never detached
    const jpeg1 = await renderPdfPageToJpeg(storedSource!.fileBuffer!, 2);
    const jpeg2 = await renderPdfPageToJpeg(storedSource!.fileBuffer!, 2);
    expect(jpeg1.byteLength).toBeGreaterThan(0);
    expect(jpeg2.byteLength).toBeGreaterThan(0);
    expect(storedSource!.fileBuffer!.byteLength).toBeGreaterThan(100);

    // Run Vision pipeline on page 2 after simulated refresh
    const provider = new FakeProvider();
    provider.enqueueText(
      'Transkripsi Diagram Arsitektur Von Neumann: CPU terhubung dengan Unit Memori Utama dan Perangkat I/O melalui Bus Sistem.',
    );

    const visionResult = await runVisionForPage({
      page: storedPages[1]!,
      model: 'gemini-2.5-flash',
      provider,
    });

    expect(visionResult.visionText).toContain('Arsitektur Von Neumann');

    // Verify rendered image is stored as ArrayBuffer (not Blob) on PageRecord in Dexie
    const updatedPage2 = await pagesRepo.get(storedPages[1]!.id);
    expect(updatedPage2?.image).toBeInstanceOf(ArrayBuffer);
    expect(updatedPage2?.visionText).toContain('Arsitektur Von Neumann');

    // Rejoin clean/dedup/chunk and verify the vision text is now in the source's chunks
    await rejoinVisionSourcesToChunks(projectId, [sourceId]);
    const chunks = await chunksRepo.listBySource(sourceId);
    expect(chunks.some((c) => c.text.includes('Arsitektur Von Neumann'))).toBe(true);
  });

  it('catches QuotaExceededError during ingestFile and throws a clear Indonesian message', async () => {
    const projectId = await getOrCreateDefaultProject();
    const pdfBuffer = await createTwoPageFixturePdf();

    vi.spyOn(sourcesRepo, 'put').mockRejectedValueOnce(
      Object.assign(new Error('QuotaExceededError'), { name: 'QuotaExceededError' }),
    );

    await expect(
      ingestFile(
        {
          name: 'besar.pdf',
          buffer: pdfBuffer,
          mimeType: 'application/pdf',
        },
        projectId,
      ),
    ).rejects.toThrow(/Penyimpanan peramban penuh \(QuotaExceededError\)/);
  });

  it('reproduces PDF without fileBuffer and needsVision page: fails deterministically without retry and supports disableVisionPageAndSkipTask', async () => {
    const projectId = await getOrCreateDefaultProject();
    const sourceId = 'src-legacy-no-buffer';

    await sourcesRepo.put({
      id: sourceId,
      projectId,
      name: 'kuliah-lama.pdf',
      kind: 'pdf',
      mime: 'application/pdf',
      sizeBytes: 50_000,
      enabled: true,
      order: 0,
      pageCount: 2,
      rawTokens: 200,
      cleanTokens: 180,
      createdAt: Date.now(),
      // Intentionally no fileBuffer (simulating PDF uploaded before fileBuffer persistence or > 25 MB)
    });

    const page2Id = `${sourceId}-p20`;
    await pagesRepo.bulkPut([
      {
        id: `${sourceId}-p1`,
        sourceId,
        projectId,
        index: 1,
        rawText: 'Halaman pertama dengan teks panjang tentang basis data relasional dan normalisasi.',
        cleanText: 'Halaman pertama dengan teks panjang tentang basis data relasional dan normalisasi.',
        enabled: true,
        needsVision: false,
        visionMarked: false,
        tokens: 150,
      },
      {
        id: page2Id,
        sourceId,
        projectId,
        index: 20,
        rawText: 'Scan',
        cleanText: 'Scan',
        enabled: true,
        needsVision: true,
        visionMarked: false,
        tokens: 2,
      },
    ]);

    const taskId = `${projectId}:vision:${page2Id}`;
    await tasksRepo.put({
      id: taskId,
      projectId,
      phase: 'vision',
      status: 'running',
      refId: page2Id,
      label: 'Vision, hal. 20 (kuliah-lama.pdf)',
      attempts: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const provider = new FakeProvider();
    const page2 = (await pagesRepo.get(page2Id))!;

    let attemptCount = 0;
    await expect(
      withRetry(async () => {
        attemptCount += 1;
        return runVisionForPage({
          page: page2,
          model: 'gemini-2.5-flash-lite',
          provider,
        });
      }),
    ).rejects.toMatchObject({
      kind: 'invalid_output',
      message: MISSING_PDF_BUFFER_MESSAGE,
    });

    // Must fail on attempt #1 with ZERO automatic retries
    expect(attemptCount).toBe(1);
    expect(provider.callCount('generateText')).toBe(0);

    // User clicks "Matikan halaman ini"
    await disableVisionPageAndSkipTask(taskId, page2Id);

    const updatedPage = await pagesRepo.get(page2Id);
    const updatedTask = await tasksRepo.get(taskId);
    expect(updatedPage?.enabled).toBe(false);
    expect(updatedTask?.status).toBe('skipped');
  });

  it('stores fileBuffer for all PDFs up to maxStoredPdfBufferBytes even without initial needsVision, and omits + notifies above limit', async () => {
    const projectId = await getOrCreateDefaultProject();

    // Create a 1-page PDF where needsVision is false (>= 40 chars)
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage([600, 800]);
    page.drawText(
      'Halaman teks lengkap lebih dari empat puluh karakter sehingga needsVision bernilai false saat awal diunggah.',
      { x: 50, y: 700, size: 12 },
    );
    const pdfBytes = await pdfDoc.save();
    const pdfBuffer = pdfBytes.buffer.slice(
      pdfBytes.byteOffset,
      pdfBytes.byteOffset + pdfBytes.byteLength,
    ) as ArrayBuffer;

    const normalSourceId = await ingestFile(
      {
        name: 'teks-penuh.pdf',
        buffer: pdfBuffer,
        mimeType: 'application/pdf',
      },
      projectId,
    );
    const normalSource = await sourcesRepo.get(normalSourceId);
    expect(normalSource?.fileBuffer).toBeInstanceOf(ArrayBuffer);

    // Clear fileBuffers via sourcesRepo.clearAllFileBuffers()
    const cleared = await sourcesRepo.clearAllFileBuffers();
    expect(cleared).toBe(1);
    const afterClear = await sourcesRepo.get(normalSourceId);
    expect(afterClear?.fileBuffer).toBeUndefined();

    // Temporarily lower limit to 100 bytes to test above-limit behavior without allocating 26 MB
    const originalLimit = INGEST_LIMITS.maxStoredPdfBufferBytes;
    (INGEST_LIMITS as { maxStoredPdfBufferBytes: number }).maxStoredPdfBufferBytes = 100;
    try {
      useUIStore.getState().setIngestNotice(null);
      const largeSourceId = await ingestFile(
        {
          name: 'raksasa.pdf',
          buffer: pdfBuffer,
          mimeType: 'application/pdf',
        },
        projectId,
      );
      const largeSource = await sourcesRepo.get(largeSourceId);
      expect(largeSource?.fileBuffer).toBeUndefined();
      expect(useUIStore.getState().ingestNotice).toContain('raksasa.pdf');
    } finally {
      (INGEST_LIMITS as { maxStoredPdfBufferBytes: number }).maxStoredPdfBufferBytes =
        originalLimit;
    }

    // Verify size: 0 on file wrapper still records non-zero sizeBytes from rawBuffer.byteLength
    const zeroSizeWrapperId = await ingestFile(
      {
        name: 'zero-size-prop.pdf',
        buffer: pdfBuffer,
        mimeType: 'application/pdf',
        size: 0,
      },
      projectId,
    );
    const zeroSizeSource = await sourcesRepo.get(zeroSizeWrapperId);
    expect(zeroSizeSource?.sizeBytes).toBe(pdfBuffer.byteLength);
    expect(zeroSizeSource?.sizeBytes).toBeGreaterThan(0);
  });
});

