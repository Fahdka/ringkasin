import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeProvider } from '../../ai/fake';
import { db } from '../../db/db';
import { projectsRepo, tasksRepo } from '../../db/repos';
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

  it('renders PreflightPanel metrics and triggers onConfirmStart via accessible button', () => {
    const onConfirmStart = vi.fn();
    render(
      <PreflightPanel
        isRunning={false}
        onConfirmStart={onConfirmStart}
        estimate={{
          phases: {
            vision: {
              phase: 'vision',
              requests: 2,
              cachedRequests: 0,
              estimatedInputTokens: 640,
              maxOutputTokensPerRequest: 1500,
              totalMaxOutputTokens: 3000,
            },
            map: {
              phase: 'map',
              requests: 4,
              cachedRequests: 1,
              estimatedInputTokens: 18000,
              maxOutputTokensPerRequest: 1500,
              totalMaxOutputTokens: 6000,
            },
            outline: {
              phase: 'outline',
              requests: 1,
              cachedRequests: 0,
              estimatedInputTokens: 800,
              maxOutputTokensPerRequest: 1500,
              totalMaxOutputTokens: 1500,
            },
            reduce: {
              phase: 'reduce',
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
    const startBtn = screen.getByRole('button', { name: /konfirmasi & mulai proses/i });
    expect(startBtn).toBeEnabled();
    fireEvent.click(startBtn);
    expect(onConfirmStart).toHaveBeenCalledTimes(1);
  });

  it('renders failed task chip and resets task to pending when retry button is clicked', async () => {
    await tasksRepo.put({
      id: `${projectId}:map:chunk-99`,
      projectId,
      phase: 'map',
      status: 'error',
      refId: 'chunk-99',
      attempts: 2,
      error: 'Koneksi terputus',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const provider = new FakeProvider();
    render(<PipelinePanel projectId={projectId} providerOverride={provider} />);

    const retryBtn = await screen.findByRole('button', {
      name: /gagal — coba lagi chunk-99/i,
    });
    expect(retryBtn).toBeInTheDocument();

    fireEvent.click(retryBtn);

    await waitFor(async () => {
      const updated = await tasksRepo.get(`${projectId}:map:chunk-99`);
      expect(updated?.status).toBe('pending');
    });
  });

  it('loads models dynamically in SettingsModal and warns when selected model is not in the loaded list', async () => {
    const provider = new FakeProvider();
    provider.setModels([
      { id: 'gemini-3.0-flash', displayName: 'Gemini 3.0 Flash' },
      { id: 'gemini-3.0-pro', displayName: 'Gemini 3.0 Pro' },
    ]);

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
    await waitFor(() => {
      expect(mapInput.value).toBe('gemini-3.0-flash');
    });

    // Type a custom model ID that is not in the loaded list
    fireEvent.change(mapInput, { target: { value: 'gemini-custom-unverified' } });

    const warning = await screen.findByRole('alert');
    expect(warning).toHaveTextContent(/tidak ditemukan dalam daftar model yang dimuat/i);

    await waitFor(async () => {
      const saved = await db.settings.get('mapModel');
      expect(saved?.value).toBe('gemini-custom-unverified');
    });
  });
});

