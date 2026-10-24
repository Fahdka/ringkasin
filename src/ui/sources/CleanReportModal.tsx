import React from 'react';
import type { CleaningReport } from '../../db/types';

interface CleanReportModalProps {
  isOpen: boolean;
  onClose: () => void;
  sourceName: string;
  report?: CleaningReport;
}

export const CleanReportModal: React.FC<CleanReportModalProps> = ({
  isOpen,
  onClose,
  sourceName,
  report,
}) => {
  if (!isOpen || !report) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-md bg-surface border border-line rounded-lg shadow-sm flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-line">
          <h2 className="text-[15px] font-semibold">Laporan Pembersihan & Dedup</h2>
          <button type="button" onClick={onClose} className="text-muted hover:text-fg text-[14px]">
            ✕
          </button>
        </div>

        <div className="p-4 flex flex-col gap-3 text-[13px]">
          <p className="font-medium text-fg truncate">Berkas: {sourceName}</p>

          <div className="border border-line rounded-md divide-y divide-line">
            <div className="flex justify-between p-2">
              <span className="text-muted">Nomor halaman dibuang</span>
              <span className="font-mono">{report.removedPageNumbers} baris</span>
            </div>
            <div className="flex justify-between p-2">
              <span className="text-muted">Header/footer berulang</span>
              <span className="font-mono">{report.removedHeaderFooterLines} baris</span>
            </div>
            <div className="flex justify-between p-2">
              <span className="text-muted">Daftar isi / dot leaders</span>
              <span className="font-mono">{report.removedTocLines} baris</span>
            </div>
            <div className="flex justify-between p-2">
              <span className="text-muted">Daftar pustaka</span>
              <span className="font-mono">{report.removedBibliographyLines} baris</span>
            </div>
            <div className="flex justify-between p-2">
              <span className="text-muted">Slide pembuka/penutup (boilerplate)</span>
              <span className="font-mono">{report.droppedBoilerplatePages} halaman</span>
            </div>
            <div className="flex justify-between p-2">
              <span className="text-muted">Slide build-up (duplikasi kumulatif)</span>
              <span className="font-mono">{report.droppedBuildUpPages} halaman</span>
            </div>
            <div className="flex justify-between p-2">
              <span className="text-muted">Paragraf duplikat (MinHash Jaccard ≥ 0.85)</span>
              <span className="font-mono">{report.dedup.length} paragraf</span>
            </div>
          </div>

          {report.dedup.length > 0 && (
            <div className="mt-1">
              <span className="text-[12px] font-semibold text-muted block mb-1">Rincian Dedup:</span>
              <div className="max-h-32 overflow-y-auto text-[11px] font-mono border border-line rounded p-2 bg-app space-y-1">
                {report.dedup.map((d, i) => (
                  <div key={i} className="text-muted">
                    <span className="text-fg">{d.droppedRef}</span> ➔ digabung ke {d.keptRef}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="flex justify-end p-3 border-t border-line bg-app">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-4 bg-primary text-primary-fg rounded-md text-[13px] font-medium"
          >
            Tutup
          </button>
        </div>
      </div>
    </div>
  );
};

