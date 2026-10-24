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

  it('hides stale retry counter on pending tasks, expands sanitized "Detail teknis" without API key, and resets phase via "Ulangi fase ini"', async () => {
    const secretKey = 'AIzaSySecretKeyInUiDiagnostics123456';

    // Task 1: failed Map task with technical diagnostics (containing a secret key that must be redacted)
    await tasksRepo.put({
      id: `${projectId}:map:c1`,
      projectId,
      phase: 'map',
      status: 'error',
      refId: 'c1',
      label: 'Map, chunk 1 (hal. 1-19)',
      attempts: 2,
      error: `Keluaran model terpotong karena mencapai batas token maksimum (MAX_TOKENS). key=${secretKey}`,
      diagnostics: {
        httpStatus: 200,
        googleStatus: 'OK',
        apiMessage: `MAX_TOKENS pada panggilan dengan key=${secretKey}`,
        finishReason: 'MAX_TOKENS',
        promptTokenCount: 1050,
        candidatesTokenCount: 80,
        thoughtsTokenCount: 1420,
        model: 'gemini-3.5-flash-lite',
        modePath: 'json_fallback',
        requestChars: 4200,
        errorDetails: `fieldViolations: thinking_config: unsupported for key=${secretKey}`,
        sentParams: {
          variantId: 'b_schema_no_thinking',
          variantLabel: '(b) skema tanpa thinkingConfig',
          hasSchema: true,
          responseMimeType: 'application/json',
          thinkingConfig: null,
          maxOutputTokens: 3548,
          temperature: 0.1,
        },
        attemptedVariants: [
          {
            id: 'a_schema_thinking',
            label: '(a) skema + thinkingConfig',
            modePath: 'schema',
            hasSchema: true,
            thinkingConfig: { thinkingBudget: 0 },
            httpStatus: 400,
            apiMessage: `400 INVALID_ARGUMENT key=${secretKey}`,
            errorDetails: `fieldViolations: thinking_budget: invalid key=${secretKey}`,
          },
        ],
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    // Task 2: pending Map task that had a leftover attempts=2 from an earlier run -> must NOT display "percobaan #2"
    await tasksRepo.put({
      id: `${projectId}:map:c2`,
      projectId,
      phase: 'map',
      status: 'pending',
      refId: 'c2',
      label: 'Map, chunk 2 (hal. 20-20)',
      attempts: 2,
      lastErrorKind: 'server',
      lastErrorMessage: 'Gangguan lama',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const provider = new FakeProvider();
    render(<PipelinePanel projectId={projectId} providerOverride={provider} />);

    // Pending task c2 is visible as "Menunggu" and does NOT show "Gangguan lama"
    expect(await screen.findByText('Map, chunk 2 (hal. 20-20)')).toBeInTheDocument();
    expect(screen.queryByText(/Gangguan lama/i)).not.toBeInTheDocument();

    // Open "Detail teknis" on failed task c1
    const detailBtn = screen.getByRole('button', { name: /detail teknis/i });
    fireEvent.click(detailBtn);

    expect(await screen.findByText(/thoughtsTokenCount=1420/i)).toBeInTheDocument();
    expect(screen.getByText(/fallback JSON/i)).toBeInTheDocument();
    expect(screen.getByText(/\(b\) skema tanpa thinkingConfig/i)).toBeInTheDocument();
    expect(screen.getByText(/fieldViolations: thinking_config/i)).toBeInTheDocument();
    expect(screen.getByText(/\(a\) skema \+ thinkingConfig/i)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(secretKey);

    // Click "Salin detail"
    const copyBtn = screen.getByRole('button', { name: /salin detail/i });
    fireEvent.click(copyBtn);
    expect(await screen.findByText(/tersalin/i)).toBeInTheDocument();

    // Click "Ulangi fase ini (map)" -> resets both c1 and c2 to pending with attempts = 0
    const resetPhaseBtn = screen.getByRole('button', { name: /ulangi fase ini \(map\)/i });
    fireEvent.click(resetPhaseBtn);

    await waitFor(async () => {
      const c1 = await tasksRepo.get(`${projectId}:map:c1`);
      const c2 = await tasksRepo.get(`${projectId}:map:c2`);
      expect(c1?.status).toBe('pending');
      expect(c1?.attempts).toBe(0);
      expect(c1?.diagnostics).toBeUndefined();
      expect(c2?.status).toBe('pending');
      expect(c2?.attempts).toBe(0);
    });
  });

  it('runs API Diagnosis from SettingsModal after confirmation dialog and displays probe table + "Salin hasil" without API key', async () => {
    const provider = new FakeProvider();
    provider.setTextHandler(() => ({
      text: JSON.stringify({
        a: 'ok',
        nodes: [
          {
            topic: 'Topik Uji',
            summary: 'Ringkasan singkat.',
            keyPoints: ['Poin 1'],
            definitions: [],
            formulas: [],
            examples: [],
            comparisons: [],
            emphasis: false,
            pages: { from: 1, to: 1 },
          },
        ],
      }),
      usage: { inputTokens: 20, outputTokens: 10, cachedTokens: 0, thoughtsTokens: 0 },
    }));

    render(
      <SettingsModal
        isOpen={true}
        onClose={() => {}}
        projectId={projectId}
        providerOverride={provider}
        diagnosisDelayMs={0}
      />,
    );

    const diagBtn = await screen.findByRole('button', { name: /diagnosa api/i });
    fireEvent.click(diagBtn);

    // Confirmation dialog appears with required text
    expect(
      await screen.findByText(/Mengirim sekitar 12 permintaan kecil ke model terpilih/i),
    ).toBeInTheDocument();

    const startDiagBtn = screen.getByRole('button', { name: /mulai diagnosa/i });
    fireEvent.click(startDiagBtn);

    // Wait for probe results P1..P8 to render in the table
    expect(await screen.findByText('P1')).toBeInTheDocument();
    expect(await screen.findByText('P8')).toBeInTheDocument();
    expect(await screen.findByText(/Profil disimpan ke pengaturan/i)).toBeInTheDocument();

    const copyBtn = screen.getByRole('button', { name: /salin hasil/i });
    fireEvent.click(copyBtn);
    expect(await screen.findByText(/tersalin/i)).toBeInTheDocument();
  });
});

