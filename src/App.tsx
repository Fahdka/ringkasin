import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { FileText, Loader2 } from 'lucide-react';
import {
  projectsRepo,
  recoverCrashedTasks,
  settingsRepo,
  sourcesRepo,
} from './db/repos';
import { useUIStore } from './state/ui';
import { TopBar } from './ui/layout/TopBar';
import { PipelinePanel } from './ui/pipeline/PipelinePanel';
import { PromptPanel } from './ui/prompt/PromptPanel';
import { ResultPreviewPanel } from './ui/result/ResultPreviewPanel';
import { syncDocumentTheme, SettingsModal } from './ui/settings/SettingsModal';
import { AccurateTokenButton } from './ui/sources/AccurateTokenButton';
import { DropZone } from './ui/sources/DropZone';
import {
  getOrCreateDefaultProject,
  ingestFile,
  ingestPastedText,
} from './ui/sources/ingestPipeline';
import { PasteTextModal } from './ui/sources/PasteTextModal';
import { SourceList } from './ui/sources/SourceList';

export default function App() {
  const [projectId, setProjectId] = useState<string | null>(null);
  const [isPasteModalOpen, setIsPasteModalOpen] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const activeTab = useUIStore((s) => s.activeTab);
  const setActiveTab = useUIStore((s) => s.setActiveTab);
  const isSettingsOpen = useUIStore((s) => s.isSettingsOpen);
  const setSettingsOpen = useUIStore((s) => s.setSettingsOpen);
  const ingestNotice = useUIStore((s) => s.ingestNotice);
  const setIngestNotice = useUIStore((s) => s.setIngestNotice);

  useEffect(() => {
    void recoverCrashedTasks();
    void settingsRepo.getOr('theme', 'system').then(syncDocumentTheme);
    void getOrCreateDefaultProject().then(setProjectId);
  }, []);

  const project = useLiveQuery(
    () => (projectId ? projectsRepo.get(projectId) : Promise.resolve(undefined)),
    [projectId],
  );

  const sources =
    useLiveQuery(
      () => (projectId ? sourcesRepo.listByProject(projectId) : Promise.resolve([])),
      [projectId],
    ) || [];

  const handleFilesSelected = async (files: File[]) => {
    if (!projectId || files.length === 0) return;

    setIsProcessing(true);
    setErrorMessage(null);

    for (let i = 0; i < files.length; i++) {
      const file = files[i]!;
      setStatusMessage(`Mengurai berkas (${i + 1}/${files.length}): ${file.name}...`);
      try {
        await ingestFile(file, projectId);
      } catch (err: unknown) {
        const msg =
          err instanceof Error ? err.message : 'Terjadi kesalahan saat memproses berkas.';
        setErrorMessage(msg);
        break;
      }
    }

    setIsProcessing(false);
    setStatusMessage(null);
  };

  const handlePasteSubmit = async (title: string, text: string) => {
    if (!projectId) return;
    setIsProcessing(true);
    setErrorMessage(null);
    setStatusMessage('Memproses teks tempelan...');

    try {
      await ingestPastedText(text, title, projectId);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal memproses teks.';
      setErrorMessage(msg);
    } finally {
      setIsProcessing(false);
      setStatusMessage(null);
    }
  };

  if (!projectId || !project) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-app text-muted text-[13px]">
        <Loader2 size={18} className="animate-spin mr-2" />
        <span>Memuat basis data Ringkasin...</span>
      </div>
    );
  }

  const totalTokens = sources.reduce((sum, s) => sum + (s.enabled ? s.cleanTokens : 0), 0);
  const currentRightTab =
    activeTab === 'pipeline' || activeTab === 'result' ? activeTab : 'prompt';

  return (
    <div className="flex min-h-dvh flex-col bg-app text-fg">
      <TopBar projectId={projectId} projectName={project.name} />

      <main className="flex-1 flex flex-col md:flex-row divide-y md:divide-y-0 md:divide-x divide-line">
        {/* Panel Sumber (Left / Mobile Top) */}
        <section
          className="w-full md:w-[360px] lg:w-[380px] p-4 flex flex-col gap-4 overflow-y-auto shrink-0"
          aria-label="Panel Sumber Materi"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-[15px] font-semibold">Sumber Materi</h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setIsPasteModalOpen(true)}
                disabled={isProcessing}
                className="flex items-center gap-1.5 h-8 px-2.5 border border-line rounded-md text-[12px] font-medium hover:bg-surface disabled:opacity-50 transition-colors"
                title="Tempel teks materi mentah"
              >
                <FileText size={13} />
                <span>Tempel Teks</span>
              </button>
            </div>
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="p-3 border border-status-error/40 bg-status-error/10 text-status-error rounded-md text-[12px] flex items-start justify-between"
            >
              <span>{errorMessage}</span>
              <button
                type="button"
                onClick={() => setErrorMessage(null)}
                className="ml-2 font-bold hover:opacity-80"
              >
                ✕
              </button>
            </div>
          )}

          {ingestNotice && (
            <div
              role="status"
              className="p-3 border border-status-warning/40 bg-status-warning/10 text-status-warning rounded-md text-[12px] flex items-start justify-between"
            >
              <span>{ingestNotice}</span>
              <button
                type="button"
                onClick={() => setIngestNotice(null)}
                aria-label="Tutup pemberitahuan"
                className="ml-2 font-bold hover:opacity-80"
              >
                ✕
              </button>
            </div>
          )}

          <DropZone onFilesSelected={handleFilesSelected} disabled={isProcessing} />

          {statusMessage && (
            <div className="flex items-center gap-2 text-[12px] text-muted font-mono bg-surface p-2.5 border border-line rounded">
              <Loader2 size={14} className="animate-spin text-primary" />
              <span>{statusMessage}</span>
            </div>
          )}

          <div className="flex items-center justify-between mt-2 pt-2 border-t border-line/60">
            <span className="text-[12px] font-medium text-muted">
              Daftar Berkas ({sources.length})
            </span>
            <AccurateTokenButton projectId={projectId} totalEstimatedTokens={totalTokens} />
          </div>

          <SourceList projectId={projectId} />
        </section>

        {/* Panel Ruang Kerja (Prompt | Alur | Hasil) */}
        <section
          className="flex-1 flex flex-col min-w-0 bg-app"
          aria-label="Ruang Kerja Utama"
        >
          <nav
            aria-label="Tab Ruang Kerja"
            className="flex items-center gap-1 px-4 border-b border-line bg-surface h-10 shrink-0"
          >
            {(
              [
                { id: 'prompt', label: 'Prompt' },
                { id: 'pipeline', label: 'Alur' },
                { id: 'result', label: 'Hasil' },
              ] as const
            ).map((tab) => {
              const isSelected = currentRightTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => setActiveTab(tab.id)}
                  className={`h-8 px-3 rounded-md text-[13px] font-medium transition-colors ${
                    isSelected
                      ? 'bg-app text-fg border border-line'
                      : 'text-muted hover:text-fg'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>

          <div className="flex-1 overflow-y-auto">
            {currentRightTab === 'prompt' && <PromptPanel project={project} />}
            {currentRightTab === 'pipeline' && <PipelinePanel projectId={projectId} />}
            {currentRightTab === 'result' && <ResultPreviewPanel projectId={projectId} />}
          </div>
        </section>
      </main>

      <PasteTextModal
        isOpen={isPasteModalOpen}
        onClose={() => setIsPasteModalOpen(false)}
        onSubmit={handlePasteSubmit}
      />

      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setSettingsOpen(false)}
        projectId={projectId}
      />
    </div>
  );
}
