import React, { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { pagesRepo, sourcesRepo } from '../../db/repos';
import type { SourceRecord } from '../../db/types';
import { ChevronDown, ChevronRight, FileText, Image, Info, Trash2 } from 'lucide-react';
import { formatBytes, formatPercent } from '../../lib/format';
import { CleanReportModal } from './CleanReportModal';
import { PageGrid } from './PageGrid';
import { recomputeSourcePipelines } from './ingestPipeline';

interface SourceListProps {
  projectId: string;
}

export const SourceList: React.FC<SourceListProps> = ({ projectId }) => {
  const sources = useLiveQuery(() => sourcesRepo.listByProject(projectId), [projectId]) || [];
  const [expandedSourceId, setExpandedSourceId] = useState<string | null>(null);
  const [reportModalSource, setReportModalSource] = useState<SourceRecord | null>(null);

  const pages = useLiveQuery(
    () => (expandedSourceId ? pagesRepo.listBySource(expandedSourceId) : Promise.resolve([])),
    [expandedSourceId],
  ) || [];

  const handleToggleSource = async (sourceId: string, enabled: boolean) => {
    await sourcesRepo.setEnabled(sourceId, enabled);
    const sPages = await pagesRepo.listBySource(sourceId);
    await Promise.all(sPages.map((p) => pagesRepo.setEnabled(p.id, enabled)));
    await recomputeSourcePipelines(sourceId, projectId);
  };

  const handleDeleteSource = async (sourceId: string) => {
    if (confirm('Hapus berkas ini dari daftar sumber?')) {
      await sourcesRepo.deleteCascade(sourceId);
      if (expandedSourceId === sourceId) {
        setExpandedSourceId(null);
      }
    }
  };

  const handleTogglePage = async (pageId: string, enabled: boolean) => {
    await pagesRepo.setEnabled(pageId, enabled);
    if (expandedSourceId) {
      await recomputeSourcePipelines(expandedSourceId, projectId);
    }
  };

  const handleToggleVision = async (pageId: string, visionMarked: boolean) => {
    await pagesRepo.markVision(pageId, visionMarked);
  };

  if (sources.length === 0) {
    return (
      <div className="p-8 text-center text-muted text-[13px]">
        Belum ada materi yang diunggah. Tambahkan berkas PDF, PPTX, DOCX, atau tempel teks di atas.
      </div>
    );
  }

  return (
    <div className="flex flex-col border border-line rounded-md divide-y divide-line bg-surface">
      {sources.map((src) => {
        const isExpanded = expandedSourceId === src.id;
        const savingsRatio =
          src.rawTokens > 0 ? (src.rawTokens - src.cleanTokens) / src.rawTokens : 0;
        const savingsPercent = Math.max(0, Math.round(savingsRatio * 100));
        const savingsDisplay = savingsPercent > 0 ? `−${formatPercent(savingsRatio)}` : '0%';

        return (
          <div key={src.id} className="flex flex-col">
            <div className="flex items-start gap-2.5 p-3 text-[13px] hover:bg-app/40 transition-colors">
              <div className="pt-0.5 shrink-0 flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={src.enabled}
                  onChange={(e) => handleToggleSource(src.id, e.target.checked)}
                  className="rounded border-line text-primary focus:ring-ring"
                  aria-label={`Toggle sumber ${src.name}`}
                />
                <button
                  type="button"
                  onClick={() => setExpandedSourceId(isExpanded ? null : src.id)}
                  className="text-muted hover:text-fg"
                  title={isExpanded ? 'Tutup rincian halaman' : 'Buka rincian halaman'}
                >
                  {isExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                </button>
              </div>

              {/* Main content: Title on top line, metadata underneath */}
              <div className="flex-1 min-w-0 flex flex-col gap-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  {src.kind === 'image' ? (
                    <Image size={15} className="text-muted shrink-0" />
                  ) : (
                    <FileText size={15} className="text-muted shrink-0" />
                  )}
                  <span className="font-medium text-fg break-all line-clamp-2" title={src.name}>
                    {src.name}
                  </span>
                  <span className="text-[10px] px-1 py-0.2 rounded bg-app border border-line text-muted uppercase shrink-0 font-mono">
                    {src.kind}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-muted font-mono text-[11px]">
                  <span>{src.pageCount} hal</span>
                  <span>•</span>
                  <span>{formatBytes(src.sizeBytes)}</span>
                  <span>•</span>
                  <span className="text-fg font-semibold">≈ {src.cleanTokens} tok</span>
                  <span
                    className={`font-sans text-[11px] font-medium ${
                      savingsPercent > 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-muted'
                    }`}
                  >
                    {savingsDisplay}
                  </span>
                </div>
              </div>

              {/* Action buttons */}
              <div className="flex items-center gap-1 shrink-0 pt-0.5">
                {src.report && (
                  <button
                    type="button"
                    onClick={() => setReportModalSource(src)}
                    className="p-1 text-muted hover:text-fg rounded hover:bg-app"
                    title="Lihat laporan pembersihan"
                  >
                    <Info size={15} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleDeleteSource(src.id)}
                  className="p-1 text-muted hover:text-status-error rounded hover:bg-app"
                  title="Hapus berkas"
                  aria-label={`Hapus berkas ${src.name}`}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </div>

            {isExpanded && (
              <PageGrid
                pages={pages}
                onTogglePage={handleTogglePage}
                onToggleVision={handleToggleVision}
              />
            )}
          </div>
        );
      })}

      <CleanReportModal
        isOpen={!!reportModalSource}
        onClose={() => setReportModalSource(null)}
        sourceName={reportModalSource?.name || ''}
        report={reportModalSource?.report}
      />
    </div>
  );
};
