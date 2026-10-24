import React from 'react';
import { Play, Sparkles } from 'lucide-react';
import type { PreflightEstimate } from '../../ai/pipeline/orchestrator';
import { MODE_META } from '../../config/models';
import type { TaskPhase } from '../../db/types';
import { formatNumber } from '../../lib/format';

interface PreflightPanelProps {
  estimate: PreflightEstimate;
  isRunning: boolean;
  onConfirmStart: () => void;
}

const PHASE_LABELS: Record<TaskPhase, string> = {
  vision: '1. Vision / OCR',
  map: '2. Map (Kompresi Chunk)',
  outline: '3. Outline (Struktur Seksi)',
  reduce: '4. Reduce (Sintesis Dokumen)',
};

const PHASE_ORDER: readonly TaskPhase[] = ['vision', 'map', 'outline', 'reduce'];

export const PreflightPanel: React.FC<PreflightPanelProps> = ({
  estimate,
  isRunning,
  onConfirmStart,
}) => {
  const canStart =
    !isRunning && (estimate.totalRequests > 0 || estimate.phases.map.cachedRequests > 0);
  const modeInfo = MODE_META[estimate.modelMode] ?? MODE_META.free;

  return (
    <section
      aria-label="Estimasi Pre-flight Pipeline"
      className="bg-surface border border-line rounded-md p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles size={15} className="text-muted" />
          <h3 className="text-[14px] font-semibold text-fg">Estimasi Pre-flight</h3>
          <span className="px-2 py-0.5 rounded border border-line bg-app text-[11px] font-medium text-fg">
            {modeInfo.label}
          </span>
        </div>

        <div className="flex items-center gap-3 text-[12px] font-mono">
          <span className="text-muted">
            Mentah: <strong className="text-fg">≈ {formatNumber(estimate.rawTokens)} tok</strong>
          </span>
          <span className="text-muted">→</span>
          <span className="text-muted">
            Bersih: <strong className="text-fg">≈ {formatNumber(estimate.cleanTokens)} tok</strong>
          </span>
          <span className="px-1.5 py-0.5 rounded bg-status-done/10 text-status-done font-semibold">
            −{estimate.savingsPercent}% hemat
          </span>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-[12px] tabular-nums">
          <thead>
            <tr className="border-b border-line text-muted">
              <th className="py-1.5 pr-3 font-medium">Fase</th>
              <th className="py-1.5 px-3 font-medium">Model</th>
              <th className="py-1.5 px-3 font-medium text-right">Permintaan</th>
              <th className="py-1.5 px-3 font-medium text-right">Estimasi Token Masuk</th>
              <th className="py-1.5 pl-3 font-medium text-right">Cap Keluaran / Req</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line/60 font-mono">
            {PHASE_ORDER.map((phase) => {
              const p = estimate.phases[phase];
              return (
                <tr key={phase}>
                  <td className="py-1.5 pr-3 font-sans text-fg">{PHASE_LABELS[phase]}</td>
                  <td className="py-1.5 px-3 text-muted">{p.model}</td>
                  <td className="py-1.5 px-3 text-right">
                    {p.requests} req
                    {p.cachedRequests > 0 ? ` (+${p.cachedRequests} cache)` : ''}
                  </td>
                  <td className="py-1.5 px-3 text-right">
                    ≈ {formatNumber(p.estimatedInputTokens)} tok
                  </td>
                  <td className="py-1.5 pl-3 text-right">
                    {formatNumber(p.maxOutputTokensPerRequest)} tok
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t border-line font-mono font-semibold text-fg">
              <td className="pt-2 pr-3 font-sans" colSpan={2}>
                Total ({estimate.visionPagesCount} halaman Vision)
              </td>
              <td className="pt-2 px-3 text-right">{estimate.totalRequests} req</td>
              <td className="pt-2 px-3 text-right">
                ≈ {formatNumber(estimate.totalEstimatedInputTokens)} tok
              </td>
              <td className="pt-2 pl-3 text-right">
                maks {formatNumber(estimate.totalMaxOutputTokens)} tok
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="flex items-center justify-between pt-2 border-t border-line/60">
        <span className="text-[11px] text-muted">
          Tidak ada panggilan API yang dikirim sebelum Anda menekan tombol konfirmasi.
        </span>
        <button
          type="button"
          onClick={onConfirmStart}
          disabled={!canStart}
          className="h-8 px-3.5 bg-primary text-primary-fg rounded-md text-[12px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
        >
          <Play size={13} />
          <span>Konfirmasi & Mulai Proses</span>
        </button>
      </div>
    </section>
  );
};
