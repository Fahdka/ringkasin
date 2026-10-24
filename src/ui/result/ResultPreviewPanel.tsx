import React, { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { FileCode2, Loader2, RefreshCw } from 'lucide-react';
import { GeminiProvider } from '../../ai/gemini';
import { regenerateSection } from '../../ai/pipeline/orchestrator';
import type { AIProvider } from '../../ai/provider';
import { outlinesRepo, sectionsRepo, settingsRepo } from '../../db/repos';
import { useUIStore } from '../../state/ui';

interface ResultPreviewPanelProps {
  projectId: string;
  providerOverride?: AIProvider;
}

export const ResultPreviewPanel: React.FC<ResultPreviewPanelProps> = ({
  projectId,
  providerOverride,
}) => {
  const setActiveTab = useUIStore((s) => s.setActiveTab);
  const setSettingsOpen = useUIStore((s) => s.setSettingsOpen);

  const outline = useLiveQuery(() => outlinesRepo.getForProject(projectId), [projectId]);
  const sections =
    useLiveQuery(() => sectionsRepo.listByProject(projectId), [projectId]) ?? [];

  const [regeneratingId, setRegeneratingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleRegenerateSection = async (sectionId: string) => {
    setErrorMsg(null);
    let provider: AIProvider | undefined = providerOverride;
    if (!provider) {
      const apiKey = (await settingsRepo.get('apiKey'))?.trim() ?? '';
      if (!apiKey) {
        setErrorMsg('API key belum diatur. Buka Pengaturan untuk mengisi Gemini API key.');
        return;
      }
      provider = new GeminiProvider(apiKey);
    }

    setRegeneratingId(sectionId);
    try {
      await regenerateSection({
        projectId,
        sectionId,
        provider,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal meregenerasi seksi.';
      setErrorMsg(msg);
    } finally {
      setRegeneratingId(null);
    }
  };

  if (sections.length === 0) {
    return (
      <div className="p-6 flex flex-col items-center justify-center text-center min-h-[320px] gap-3">
        <div className="w-10 h-10 rounded-full bg-surface border border-line flex items-center justify-center text-muted">
          <FileCode2 size={18} />
        </div>
        <h2 className="text-[20px] font-semibold text-fg">Belum Ada Hasil Sintesis</h2>
        <p className="text-[13px] text-muted max-w-md">
          Jalankan alur Map-Reduce di tab <strong>Alur</strong> untuk menghasilkan struktur
          dokumen belajar tervalidasi.
        </p>
        <button
          type="button"
          onClick={() => setActiveTab('pipeline')}
          className="h-8 px-3.5 bg-primary text-primary-fg rounded-md text-[12px] font-medium"
        >
          Ke Tab Alur
        </button>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 max-w-4xl mx-auto w-full space-y-5">
      <div className="flex items-center justify-between border-b border-line pb-3">
        <div>
          <h2 className="text-[15px] font-semibold text-fg">
            Hasil Sintesis ({sections.length} seksi)
          </h2>
          <p className="text-[12px] text-muted">
            Pratinjau terstruktur per seksi (editor blok interaktif hadir pada Tahap 5).
          </p>
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="p-3 rounded-md border border-status-error/40 bg-status-error/10 text-status-error text-[12px] flex items-center justify-between"
        >
          <span>{errorMsg}</span>
          {errorMsg.includes('Pengaturan') && (
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="underline font-medium"
            >
              Buka Pengaturan
            </button>
          )}
        </div>
      )}

      {outline && outline.sections.length > 0 && (
        <div className="bg-surface border border-line rounded-md p-3.5 space-y-1.5">
          <div className="text-[12px] font-semibold text-fg">Daftar Seksi Outline</div>
          <ol className="list-decimal pl-5 text-[12px] text-muted space-y-0.5">
            {outline.sections.map((s) => (
              <li key={s.id}>
                <span className="text-fg font-medium">{s.title}</span>{' '}
                <span className="font-mono text-[11px]">({s.nodeIds.length} node)</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      <div className="space-y-4">
        {sections.map((sec) => {
          const isBusy = regeneratingId === sec.id;
          return (
            <article
              key={sec.id}
              className="bg-surface border border-line rounded-md p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-2 border-b border-line/60 pb-2.5">
                <div>
                  <h3 className="text-[14px] font-semibold text-fg">
                    {sec.order + 1}. {sec.title}
                  </h3>
                  <span className="text-[11px] font-mono text-muted">
                    ID: {sec.id} • {sec.blocks.length} blok
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => void handleRegenerateSection(sec.id)}
                  disabled={isBusy}
                  className="h-8 px-2.5 border border-line rounded-md text-[12px] font-medium hover:bg-app inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  {isBusy ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <RefreshCw size={13} />
                  )}
                  <span>Regenerasi Seksi</span>
                </button>
              </div>

              <pre className="p-3 bg-app border border-line rounded-md overflow-x-auto text-[12px] font-mono text-fg max-h-80">
                {JSON.stringify({ title: sec.title, blocks: sec.blocks }, null, 2)}
              </pre>
            </article>
          );
        })}
      </div>
    </div>
  );
};

