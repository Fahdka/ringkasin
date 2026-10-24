import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeProvider } from '../../ai/fake';
import { MISSING_PDF_BUFFER_MESSAGE } from '../../ai/pipeline/vision';
import { db } from '../../db/db';
import { pagesRepo, projectsRepo, sourcesRepo, tasksRepo } from '../../db/repos';
import { useUIStore } from '../../state/ui';
import { SettingsModal } from '../settings/SettingsModal';
import { PipelinePanel } from './PipelinePanel';
import { PreflightPanel } from './PreflightPanel';

describe('PipelinePanel, PreflightPanel & SettingsModal UI', () => {
  const projectId = 'proj-ui-test';

  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    useUIStore.setState({ loadedModels: [], isSettingsOpen: false, activeTab: 'pipeline' });
    await projectsRepo.put({
      id: projectId,
      name: 'Proyek Uji UI',
      courseName: 'Basis Data',
      presetId: 'kisi_kisi',
      outputLang: 'id',
      density: 'seimbang',
      customInstructions: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders PreflightPanel metrics, active mode, per-phase models, and triggers onConfirmStart via accessible button', () => {
    const onConfirmStart = vi.fn();
    render(
      <PreflightPanel
        isRunning={false}
        onConfirmStart={onConfirmStart}
        estimate={{
          modelMode: 'free',
          modelsByPhase: {
            vision: 'gemini-3.0-flash-lite',
            map: 'gemini-3.0-flash-lite',
            outline: 'gemini-3.0-flash',
            reduce: 'gemini-3.0-flash',
          },
          phases: {
            vision: {
              phase: 'vision',
              model: 'gemini-3.0-flash-lite',
              requests: 2,
              cachedRequests: 0,
              estimatedInputTokens: 640,
              maxOutputTokensPerRequest: 1500,
              totalMaxOutputTokens: 3000,
            },
            map: {
              phase: 'map',
              model: 'gemini-3.0-flash-lite',
              requests: 4,
              cachedRequests: 1,
              estimatedInputTokens: 18000,
              maxOutputTokensPerRequest: 1500,
              totalMaxOutputTokens: 6000,
            },
            outline: {
              phase: 'outline',
              model: 'gemini-3.0-flash',
              requests: 1,
              cachedRequests: 0,
              estimatedInputTokens: 800,
              maxOutputTokensPerRequest: 1500,
              totalMaxOutputTokens: 1500,
            },
            reduce: {
              phase: 'reduce',
              model: 'gemini-3.0-flash',
              requests: 3,
              cachedRequests: 0,
              estimatedInputTokens: 4500,
              maxOutputTokensPerRequest: 3500,
              totalMaxOutputTokens: 10500,
            },
          },
          visionPagesCount: 2,
          rawTokens: 30000,
          cleanTokens: 19800,
          savedTokens: 10200,
          savingsPercent: 34,
          totalRequests: 10,
          totalEstimatedInputTokens: 23940,
          totalMaxOutputTokens: 21000,
        }}
      />,
    );

    expect(screen.getByText(/−34% hemat/i)).toBeInTheDocument();
    expect(screen.getByText(/Mode Gratis/i)).toBeInTheDocument();
    expect(screen.getAllByText('gemini-3.0-flash-lite').length).toBeGreaterThanOrEqual(2);
    const startBtn = screen.getByRole('button', { name: /konfirmasi & mulai proses/i });
    expect(startBtn).toBeEnabled();
    fireEvent.click(startBtn);
    expect(onConfirmStart).toHaveBeenCalledTimes(1);
  });

  it('renders human-readable task labels (raw ID only as title), retry transparency, and "Matikan halaman ini" action for Vision error', async () => {
    const sourceId = 'src-pdf-1';
    const pageId = 'page-random-id-999';
    await sourcesRepo.put({
      id: sourceId,
      projectId,
      name: 'algoritma.pdf',
      kind: 'pdf',
      mime: 'application/pdf',
      sizeBytes: 12000,
      enabled: true,
      order: 0,
      pageCount: 20,
      rawTokens: 500,
      cleanTokens: 450,
      createdAt: Date.now(),
    });
    await pagesRepo.put({
      id: pageId,
      sourceId,
      projectId,
      index: 20,
      rawText: 'Scan',
      cleanText: 'Scan',
      enabled: true,
      needsVision: true,
      visionMarked: false,
      tokens: 2,
    });

    await tasksRepo.put({
      id: `${projectId}:vision:${pageId}`,
      projectId,
      phase: 'vision',
      status: 'error',
      refId: pageId,
      label: 'Vision, hal. 20 (algoritma.pdf)',
      attempts: 1,
      error: MISSING_PDF_BUFFER_MESSAGE,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    await tasksRepo.put({
      id: `${projectId}:map:chunk-uuid-42`,
      projectId,
      phase: 'map',
      status: 'running',
      refId: 'chunk-uuid-42',
      label: 'Map, chunk 1 (hal. 1-4)',
      attempts: 2,
      lastErrorKind: 'rate_limit',
      lastErrorStatus: 429,
      lastErrorMessage: '429 Too Many Requests: batas RPM tercapai',
      retryUntil: Date.now() + 15_000,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const provider = new FakeProvider();
    render(<PipelinePanel projectId={projectId} providerOverride={provider} />);

    // Human-readable labels are visible; raw ID is only in title attribute
    const visionLabelEl = await screen.findByText('Vision, hal. 20 (algoritma.pdf)');
    expect(visionLabelEl).toBeInTheDocument();
    expect(screen.queryByText(pageId)).not.toBeInTheDocument();

    const mapLabelEl = await screen.findByText('Map, chunk 1 (hal. 1-4)');
    expect(mapLabelEl).toBeInTheDocument();
    expect(screen.queryByText('chunk-uuid-42')).not.toBeInTheDocument();

    // Retry transparency shows error kind, HTTP status, message, and countdown
    expect(await screen.findByText(/rate_limit \(HTTP 429\)/i)).toBeInTheDocument();
    expect(screen.getByText(/batas RPM tercapai/i)).toBeInTheDocument();
    expect(screen.getByText(/menunggu \d+ dtk/i)).toBeInTheDocument();

    // Click "Matikan halaman ini" on failed Vision task
    const disablePageBtn = screen.getByRole('button', {
      name: /matikan halaman ini/i,
    });
    fireEvent.click(disablePageBtn);

    await waitFor(async () => {
      const updatedTask = await tasksRepo.get(`${projectId}:vision:${pageId}`);
      const updatedPage = await pagesRepo.get(pageId);
      expect(updatedTask?.status).toBe('skipped');
      expect(updatedPage?.enabled).toBe(false);
    });
  });

  it('supports Mode Gratis, Mode Kualitas, and Kustom segmented control plus "Hapus data berkas asli" in SettingsModal', async () => {
    const provider = new FakeProvider();
    provider.setModels([
      { id: 'gemini-3.0-flash-lite', displayName: 'Gemini 3.0 Flash-Lite' },
      { id: 'gemini-3.0-flash', displayName: 'Gemini 3.0 Flash' },
      { id: 'gemini-3.0-pro', displayName: 'Gemini 3.0 Pro' },
    ]);

    await sourcesRepo.put({
      id: 'src-with-buf',
      projectId,
      name: 'catatan.pdf',
      kind: 'pdf',
      mime: 'application/pdf',
      sizeBytes: 1024,
      enabled: true,
      order: 0,
      pageCount: 1,
      rawTokens: 100,
      cleanTokens: 90,
      fileBuffer: new ArrayBuffer(64),
      createdAt: Date.now(),
    });

    render(
      <SettingsModal
        isOpen={true}
        onClose={() => {}}
        projectId={projectId}
        providerOverride={provider}
      />,
    );

    const loadBtn = screen.getByRole('button', { name: /muat daftar model/i });
    fireEvent.click(loadBtn);

    const mapInput = (await screen.findByLabelText(/^Model Map \(Fast Tier\)$/i)) as HTMLInputElement;
    const reduceInput = (await screen.findByLabelText(
      /^Model Reduce & Outline \(Reasoning Tier\)$/i,
    )) as HTMLInputElement;

    // Default mode is Mode Gratis: Map = flash-lite, Reduce = flash (NOT pro)
    await waitFor(() => {
      expect(mapInput.value).toBe('gemini-3.0-flash-lite');
      expect(reduceInput.value).toBe('gemini-3.0-flash');
    });

    // Switch to Mode Kualitas: Map = flash, Reduce = pro
    const qualityRadio = screen.getByRole('radio', { name: /mode kualitas/i });
    fireEvent.click(qualityRadio);

    await waitFor(() => {
      expect(mapInput.value).toBe('gemini-3.0-flash');
      expect(reduceInput.value).toBe('gemini-3.0-pro');
    });

    // Manually edit model -> mode automatically switches to "Kustom" and warns if not in loaded list
    fireEvent.change(mapInput, { target: { value: 'gemini-custom-unverified' } });

    expect(await screen.findByRole('radio', { name: /kustom/i })).toBeInTheDocument();
    const warning = await screen.findByRole('alert');
    expect(warning).toHaveTextContent(/tidak ditemukan dalam daftar model yang dimuat/i);

    // Click "Hapus data berkas asli"
    const clearBuffersBtn = screen.getByRole('button', { name: /hapus data berkas asli/i });
    fireEvent.click(clearBuffersBtn);

    await waitFor(async () => {
      const srcAfter = await sourcesRepo.get('src-with-buf');
      expect(srcAfter?.fileBuffer).toBeUndefined();
    });
  });
});

