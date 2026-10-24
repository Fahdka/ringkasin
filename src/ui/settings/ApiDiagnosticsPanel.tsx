import React, { useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  Play,
  Square,
} from 'lucide-react';
import {
  DIAGNOSIS_DELAY_MS,
  formatDiagnosisReportText,
  runModelDiagnosis,
  type DiagnosisReport,
  type ProbeResult,
} from '../../ai/diagnose';
import { redactApiKey, type AIProvider } from '../../ai/provider';
import type { ModelOption } from '../../config/models';

export interface ApiDiagnosticsPanelProps {
  apiKey: string;
  mapModel: string;
  reduceModel: string;
  visionModel: string;
  modelChoices: readonly ModelOption[];
  providerOverride?: AIProvider;
  diagnosisDelayMs?: number;
}

export const ApiDiagnosticsPanel: React.FC<ApiDiagnosticsPanelProps> = ({
  apiKey,
  mapModel,
  reduceModel,
  visionModel,
  modelChoices,
  providerOverride,
  diagnosisDelayMs,
}) => {
  const [selectedModel, setSelectedModel] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [liveProbes, setLiveProbes] = useState<ProbeResult[]>([]);
  const [report, setReport] = useState<DiagnosisReport | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const activeModel = selectedModel.trim() || mapModel.trim();

  // Build deduplicated dropdown options with mapModel first by default
  const optionMap = new Map<string, string>();
  if (mapModel.trim()) {
    optionMap.set(mapModel.trim(), `${mapModel.trim()} (Model Map)`);
  }
  if (reduceModel.trim() && !optionMap.has(reduceModel.trim())) {
    optionMap.set(reduceModel.trim(), `${reduceModel.trim()} (Model Reduce)`);
  }
  if (visionModel.trim() && !optionMap.has(visionModel.trim())) {
    optionMap.set(visionModel.trim(), `${visionModel.trim()} (Model Vision)`);
  }
  for (const m of modelChoices) {
    if (!optionMap.has(m.id)) {
      optionMap.set(m.id, m.displayName);
    }
  }
  const dropdownOptions = Array.from(optionMap.entries()).map(([id, label]) => ({ id, label }));

  const handleOpenConfirm = () => {
    setErrorText(null);
    if (!providerOverride && !apiKey.trim()) {
      setErrorText('Masukkan Gemini API key terlebih dahulu sebelum menjalankan diagnosa.');
      return;
    }
    setConfirmOpen(true);
  };

  const handleCancelRun = () => {
    abortRef.current?.abort();
  };

  const handleConfirmRun = async () => {
    setConfirmOpen(false);
    setErrorText(null);
    setIsRunning(true);
    setLiveProbes([]);
    setReport(null);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const result = await runModelDiagnosis({
        model: activeModel,
        apiKey: apiKey.trim(),
        provider: providerOverride,
        delayMs: diagnosisDelayMs ?? DIAGNOSIS_DELAY_MS,
        signal: controller.signal,
        onProbeComplete: (_probe, allSoFar) => {
          setLiveProbes(allSoFar);
        },
      });
      setReport(result);
      setLiveProbes(result.probes);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Diagnosa gagal dijalankan.';
      setErrorText(redactApiKey(msg, apiKey));
    } finally {
      setIsRunning(false);
      abortRef.current = null;
    }
  };

  const handleCopyReport = async () => {
    const activeReport: DiagnosisReport | null =
      report ??
      (liveProbes.length > 0
        ? {
            model: activeModel,
            startedAt: Date.now(),
            finishedAt: Date.now(),
            probes: liveProbes,
            profile: { checkedAt: Date.now() },
          }
        : null);
    if (!activeReport) return;

    const text = formatDiagnosisReportText(activeReport, apiKey);
    try {
      await navigator.clipboard?.writeText(text);
    } catch {
      // Clipboard may be unavailable in some environments
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const displayedProbes = report ? report.probes : liveProbes;

  return (
    <div className="pt-3 border-t border-line space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-fg">
            <Activity size={13} className="text-muted" />
            <span>Diagnosa Kemampuan API per Model</span>
          </div>
          <p className="text-[11px] text-muted">
            Uji empiris bertahap (P1–P8) untuk mendeteksi dukungan <code>responseJsonSchema</code>{' '}
            dan <code>thinkingConfig</code> serta menyimpan profil model otomatis.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <select
            aria-label="Pilih model yang didiagnosa"
            value={activeModel}
            onChange={(e) => setSelectedModel(e.target.value)}
            disabled={isRunning}
            className="h-8 px-2.5 bg-app border border-line rounded-md text-[12px] font-mono text-fg"
          >
            {dropdownOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>

          {!isRunning ? (
            <button
              type="button"
              onClick={handleOpenConfirm}
              className="h-8 px-3 border border-line bg-app hover:bg-surface rounded-md text-[12px] font-medium text-fg inline-flex items-center gap-1.5 shrink-0"
            >
              <Activity size={13} />
              <span>Diagnosa API</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleCancelRun}
              className="h-8 px-3 border border-status-error/40 text-status-error hover:bg-status-error/10 rounded-md text-[12px] font-medium inline-flex items-center gap-1.5 shrink-0"
            >
              <Square size={12} />
              <span>Hentikan</span>
            </button>
          )}
        </div>
      </div>

      {confirmOpen && !isRunning && (
        <div
          role="alertdialog"
          aria-label="Konfirmasi Diagnosa API"
          className="p-3 rounded-md border border-line bg-app space-y-2 text-[12px]"
        >
          <p className="text-fg font-medium">
            Mengirim sekitar 12 permintaan kecil ke model terpilih (
            <code className="font-mono">{activeModel}</code>) secara berurutan dengan jeda 1,5
            detik antar-permintaan.
          </p>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmOpen(false)}
              className="h-7 px-3 rounded border border-line bg-surface hover:bg-app text-[12px] font-medium text-fg"
            >
              Batal
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmRun()}
              className="h-7 px-3 rounded bg-primary text-primary-fg text-[12px] font-medium inline-flex items-center gap-1.5"
            >
              <Play size={12} />
              <span>Mulai Diagnosa</span>
            </button>
          </div>
        </div>
      )}

      {errorText && (
        <div
          role="alert"
          className="p-2.5 rounded-md border border-status-error/40 bg-status-error/10 text-status-error text-[12px] flex items-center gap-2"
        >
          <AlertTriangle size={14} className="shrink-0" />
          <span>{errorText}</span>
        </div>
      )}

      {isRunning && (
        <div className="flex items-center gap-2 text-[12px] text-status-generating font-mono">
          <Loader2 size={13} className="animate-spin shrink-0" />
          <span>
            Menjalankan probe ({liveProbes.length}/12 selesai)... Jeda 1,5 dtk antar-permintaan.
          </span>
        </div>
      )}

      {displayedProbes.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-muted">
              Hasil Probe ({displayedProbes.length}/12) — Model:{' '}
              <code className="font-mono text-fg">{report?.model ?? activeModel}</code>
            </span>
            <button
              type="button"
              onClick={() => void handleCopyReport()}
              className="h-7 px-2.5 rounded border border-line bg-app hover:bg-surface text-[11px] font-medium text-fg inline-flex items-center gap-1"
            >
              {copied ? (
                <>
                  <Check size={11} className="text-status-done" />
                  <span>Tersalin</span>
                </>
              ) : (
                <>
                  <Copy size={11} />
                  <span>Salin hasil</span>
                </>
              )}
            </button>
          </div>

          <div className="overflow-x-auto border border-line rounded-md bg-app">
            <table className="w-full text-left border-collapse text-[11px] tabular-nums">
              <thead>
                <tr className="border-b border-line text-muted bg-surface">
                  <th className="py-1.5 px-2 font-medium">Probe</th>
                  <th className="py-1.5 px-2 font-medium">Parameter</th>
                  <th className="py-1.5 px-2 font-medium">Hasil</th>
                  <th className="py-1.5 px-2 font-medium">finishReason</th>
                  <th className="py-1.5 px-2 font-medium text-right">Token (in/out/thoughts)</th>
                  <th className="py-1.5 px-2 font-medium text-right">Durasi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/60 font-mono">
                {displayedProbes.map((p) => (
                  <tr key={p.id}>
                    <td className="py-1.5 px-2 align-top whitespace-nowrap">
                      <span className="font-semibold text-fg">{p.id}</span>
                      <div className="font-sans text-[10px] text-muted">{p.label}</div>
                    </td>
                    <td className="py-1.5 px-2 align-top max-w-[200px] break-words text-muted">
                      {p.paramsSummary}
                    </td>
                    <td className="py-1.5 px-2 align-top max-w-[260px] break-words font-sans">
                      {p.ok ? (
                        <span className="inline-flex items-center gap-1 text-status-done font-medium">
                          <CheckCircle2 size={11} />
                          <span>OK</span>
                        </span>
                      ) : (
                        <div className="space-y-0.5 text-status-error">
                          <div className="font-medium">
                            HTTP {p.httpStatus ?? '-'}{' '}
                            {p.googleStatus ? `(${redactApiKey(p.googleStatus, apiKey)})` : ''}
                          </div>
                          <div className="text-[10px]">
                            {redactApiKey(p.apiMessage ?? '-', apiKey)}
                          </div>
                          {p.errorDetails && (
                            <div className="text-[10px] font-mono text-muted">
                              details: {redactApiKey(p.errorDetails, apiKey)}
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-1.5 px-2 align-top whitespace-nowrap">
                      {p.finishReason ?? '-'}
                    </td>
                    <td className="py-1.5 px-2 align-top text-right whitespace-nowrap">
                      {p.inputTokens}/{p.outputTokens}/{p.thoughtsTokens}
                    </td>
                    <td className="py-1.5 px-2 align-top text-right whitespace-nowrap">
                      {p.durationMs} ms
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {report && (
            <div className="p-2 rounded border border-line bg-app text-[11px] font-mono text-muted">
              Profil disimpan ke pengaturan: supportsJsonSchema=
              <span className="text-fg">{String(report.profile.supportsJsonSchema)}</span>,
              supportsThinkingBudgetZero=
              <span className="text-fg">{String(report.profile.supportsThinkingBudgetZero)}</span>,
              supportsThinkingBudget=
              <span className="text-fg">{String(report.profile.supportsThinkingBudget)}</span>,
              supportsThinkingLevel=
              <span className="text-fg">{String(report.profile.supportsThinkingLevel)}</span>,
              bestMode=
              <span className="text-fg">
                {report.profile.bestConfig?.structuredMode ?? 'schema'}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

