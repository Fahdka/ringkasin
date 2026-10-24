import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { SourceList } from './SourceList';
import { DropZone } from './DropZone';
import { AccurateTokenButton } from './AccurateTokenButton';
import { sourcesRepo, projectsRepo } from '../../db/repos';
import { ingestFile } from './ingestPipeline';

describe('UI Source Components', () => {
  it('renders DropZone and accepts files or camera click', () => {
    const handleFiles = vi.fn();
    render(<DropZone onFilesSelected={handleFiles} />);

    expect(screen.getByRole('button', { name: /area unggah berkas/i })).toBeDefined();
    expect(screen.getByRole('button', { name: /ambil foto materi/i })).toBeDefined();
  });

  it('renders AccurateTokenButton and shows inline message when API key is not configured', async () => {
    render(<AccurateTokenButton totalEstimatedTokens={1500} />);

    const btn = screen.getByRole('button', { name: /hitung akurat/i });
    fireEvent.click(btn);

    const notice = await screen.findByRole('status');
    expect(notice.textContent).toMatch(/API key belum diatur/i);
  });

  it('renders empty state when no sources are present', () => {
    render(<SourceList projectId="proj-empty" />);
    expect(screen.getByText(/belum ada materi yang diunggah/i)).toBeDefined();
  });

  it('renders file size and savings percentage (-N% or 0%) in SourceList', async () => {
    const testProjectId = 'proj-savings-test';

    await sourcesRepo.put({
      id: 'src-saved-1',
      projectId: testProjectId,
      name: 'Analisis_Algoritma_dan_Struktur_Data_Lanjut.pdf',
      kind: 'pdf',
      mime: 'application/pdf',
      sizeBytes: 1048576, // 1.0 MB
      enabled: true,
      order: 0,
      pageCount: 15,
      rawTokens: 1000,
      cleanTokens: 750, // 25% savings -> "−25%"
      createdAt: Date.now(),
    });

    await sourcesRepo.put({
      id: 'src-saved-2',
      projectId: testProjectId,
      name: 'Catatan_Singkat.txt',
      kind: 'text',
      mime: 'text/plain',
      sizeBytes: 512, // 512 B
      enabled: true,
      order: 1,
      pageCount: 1,
      rawTokens: 200,
      cleanTokens: 200, // 0% savings -> "0%"
      createdAt: Date.now(),
    });

    render(<SourceList projectId={testProjectId} />);

    // File 1 assertions
    const file1Name = await screen.findByText('Analisis_Algoritma_dan_Struktur_Data_Lanjut.pdf');
    expect(file1Name).toBeDefined();
    expect(screen.getByText('1.0 MB')).toBeDefined();
    expect(screen.getByText('−25%')).toBeDefined();

    // File 2 assertions
    const file2Name = await screen.findByText('Catatan_Singkat.txt');
    expect(file2Name).toBeDefined();
    expect(screen.getByText('512 B')).toBeDefined();
    expect(screen.getByText('0%')).toBeDefined();
  });

  it('preserves non-zero sizeBytes when ingesting a PDF file', async () => {
    const testProjectId = 'proj-pdf-ingest-test';
    await projectsRepo.put({
      id: testProjectId,
      name: 'Test Project',
      courseName: 'Testing',
      presetId: 'kisi_kisi',
      outputLang: 'id',
      density: 'seimbang',
      customInstructions: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const page = pdfDoc.addPage([400, 600]);
    page.drawText('Materi kuliah pengujian sistem dan jaminan kualitas perangkat lunak.', {
      x: 50,
      y: 500,
      size: 12,
      font,
      color: rgb(0, 0, 0),
    });
    const pdfBytes = await pdfDoc.save();
    const originalByteLength = pdfBytes.byteLength;
    expect(originalByteLength).toBeGreaterThan(0);

    const sourceId = await ingestFile(
      {
        name: 'Materi_Pengujian.pdf',
        buffer: pdfBytes.buffer as ArrayBuffer,
        mimeType: 'application/pdf',
      },
      testProjectId,
    );

    const storedSource = await sourcesRepo.get(sourceId);
    expect(storedSource).toBeDefined();
    expect(storedSource?.sizeBytes).toBe(originalByteLength);
    expect(storedSource?.sizeBytes).toBeGreaterThan(0);
  });
});
