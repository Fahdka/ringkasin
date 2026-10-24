import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { projectsRepo, sourcesRepo } from './db/repos';
import { DropZone } from './ui/sources/DropZone';
import { PasteTextModal } from './ui/sources/PasteTextModal';
import { SourceList } from './ui/sources/SourceList';
import { AccurateTokenButton } from './ui/sources/AccurateTokenButton';
import { TopBar } from './ui/layout/TopBar';
import {
  getOrCreateDefaultProject,
  ingestFile,
  ingestPastedText,
} from './ui/sources/ingestPipeline';
import { FileText, Loader2, Sparkles } from 'lucide-react';

export default function App() {
  const [projectId, setProjectId] = useState<string | null>(null);
  const [isPasteModalOpen, setIsPasteModalOpen] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    getOrCreateDefaultProject().then(setProjectId);
  }, []);

  const project = useLiveQuery(
    () => (projectId ? projectsRepo.get(projectId) : Promise.resolve(undefined)),
    [projectId],
  );

  const sources = useLiveQuery(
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
        const msg = err instanceof Error ? err.message : 'Terjadi kesalahan saat memproses berkas.';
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

  return (
    <div className="flex min-h-dvh flex-col bg-app text-fg">
      <TopBar projectId={projectId} projectName={project.name} />

      <main className="flex-1 flex flex-col md:flex-row divide-y md:divide-y-0 md:divide-x divide-line">
        {/* Panel Sumber (Left / Mobile Top) */}
        <section
          className="w-full md:w-[380px] lg:w-[420px] p-4 flex flex-col gap-4 overflow-y-auto shrink-0"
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
            <AccurateTokenButton totalEstimatedTokens={totalTokens} />
          </div>

          <SourceList projectId={projectId} />
        </section>

        {/* Panel Pratinjau / Ruang Kerja */}
        <section className="flex-1 p-6 flex flex-col items-center justify-center text-center bg-surface/30">
          <div className="max-w-md flex flex-col items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-app border border-line flex items-center justify-center text-muted">
              <Sparkles size={20} strokeWidth={1.5} />
            </div>
            <h3 className="text-[15px] font-semibold text-fg">Ruang Kerja Ingestion Aktif</h3>
            <p className="text-[13px] text-muted">
              Materi yang Anda unggah otomatis dibersihkan (drop header/footer berulang, page number, TOC,
              dan slide kosong), dideduplikasi secara lokal dengan MinHash, dan di-chunk dengan aman.
            </p>
            <div className="mt-4 p-3 bg-app border border-line rounded-md text-left text-[12px] text-muted space-y-1 w-full font-mono">
              <div>✓ Parser: PDF, DOCX, PPTX, TXT, MD, Gambar</div>
              <div>✓ Deteksi Vision: Teks &lt; 40 karakter</div>
              <div>✓ Dedup: Jaccard threshold 0.85</div>
              <div>✓ Chunking: Target 6.000 tokens (SHA-256)</div>
            </div>
          </div>
        </section>
      </main>

      <PasteTextModal
        isOpen={isPasteModalOpen}
        onClose={() => setIsPasteModalOpen(false)}
        onSubmit={handlePasteSubmit}
      />
    </div>
  );
}
