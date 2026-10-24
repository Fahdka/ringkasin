import React, { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  EyeOff,
  Loader2,
  MinusCircle,
  Pause,
  Play,
  RotateCcw,
  Square,
  Timer,
} from 'lucide-react';
import { GeminiProvider } from '../../ai/gemini';
import {
  computePreflightEstimate,
  defaultOrchestrator,
  resetPhaseToPending,
  resetTaskToPending,
  type OrchestratorState,
  type PreflightEstimate,
} from '../../ai/pipeline/orchestrator';
import { disableVisionPageAndSkipTask } from '../../ai/pipeline/vision';
import {
  redactApiKey,
  type AIProvider,
  type RequestModePath,
  type SentParamsSummary,
  type ThinkingConfigInput,
} from '../../ai/provider';
import {
  FALLBACK_FREE_MAP_MODEL,
  FALLBACK_MAP_MODEL,
} from '../../config/models';
import {
  chunksRepo,
  outlinesRepo,
  pagesRepo,
  settingsRepo,
  sourcesRepo,
  tasksRepo,
  usageRepo,
} from '../../db/repos';
import type { UsageTotals } from '../../db/repos/usage';
import type {
  ChunkRecord,
  OutlineSection,
  PageRecord,
  SourceRecord,
  TaskPhase,
  TaskRecord,
  TaskStatus,
} from '../../db/types';
import { formatNumber } from '../../lib/format';
import { useUIStore } from '../../state/ui';
import { PreflightPanel } from './PreflightPanel';

interface PipelinePanelProps {
  projectId: string;
  providerOverride?: AIProvider;
}

const PHASE_ORDER: readonly TaskPhase[] = ['vision', 'map', 'outline', 'reduce'];

const PHASE_TITLES: Record<TaskPhase, string> = {
  vision: 'Vision (Transkripsi Halaman Scan/Foto)',
  map: 'Map (Ekstraksi KnowledgeNode per Chunk)',
  outline: 'Outline (Penyusunan Struktur Seksi)',
  reduce: 'Reduce (Sintesis Dokumen per Seksi)',
};

const EMPTY_ESTIMATE: PreflightEstimate = {
  modelMode: 'free',
  modelsByPhase: {
    vision: FALLBACK_FREE_MAP_MODEL,
    map: FALLBACK_FREE_MAP_MODEL,
    outline: FALLBACK_MAP_MODEL,
    reduce: FALLBACK_MAP_MODEL,
  },
  phases: {
    vision: {
      phase: 'vision',
      model: FALLBACK_FREE_MAP_MODEL,
      requests: 0,
      cachedRequests: 0,
      estimatedInputTokens: 0,
      maxOutputTokensPerRequest: 1500,
      totalMaxOutputTokens: 0,
    },
    map: {
      phase: 'map',
      model: FALLBACK_FREE_MAP_MODEL,
      requests: 0,
      cachedRequests: 0,
      estimatedInputTokens: 0,
      maxOutputTokensPerRequest: 1500,
      totalMaxOutputTokens: 0,
    },
    outline: {
      phase: 'outline',
      model: FALLBACK_MAP_MODEL,
      requests: 0,
      cachedRequests: 0,
      estimatedInputTokens: 0,
      maxOutputTokensPerRequest: 1500,
      totalMaxOutputTokens: 0,
    },
    reduce: {
      phase: 'reduce',
      model: FALLBACK_MAP_MODEL,
      requests: 0,
      cachedRequests: 0,
      estimatedInputTokens: 0,
      maxOutputTokensPerRequest: 3500,
      totalMaxOutputTokens: 0,
    },
  },
  visionPagesCount: 0,
  rawTokens: 0,
  cleanTokens: 0,
  savedTokens: 0,
  savingsPercent: 0,
  totalRequests: 0,
  totalEstimatedInputTokens: 0,
  totalMaxOutputTokens: 0,
};

export function resolveTaskDisplayLabel(
  task: TaskRecord,
  lookup: {
    pagesById: Map<string, PageRecord>;
    sourcesById: Map<string, SourceRecord>;
    chunks: ChunkRecord[];
    outlineSectionsById: Map<string, OutlineSection>;
    fallbackOrder: number;
  },
): string {
  if (task.label && task.label.trim().length > 0) {
    return task.label;
  }

  switch (task.phase) {
    case 'vision': {
      const page = lookup.pagesById.get(task.refId);
      if (page) {
        const source = lookup.sourcesById.get(page.sourceId);
        return `Vision, hal. ${page.index} (${source?.name ?? 'berkas'})`;
      }
      return `Vision, hal. ${lookup.fallbackOrder}`;
    }
    case 'map': {
      const chunkIdx = lookup.chunks.findIndex((c) => c.id === task.refId);
      if (chunkIdx >= 0) {
        const chunk = lookup.chunks[chunkIdx]!;
        return `Map, chunk ${chunkIdx + 1} (hal. ${chunk.pageStart}-${chunk.pageEnd})`;
      }
      return `Map, chunk ${lookup.fallbackOrder}`;
    }
    case 'outline':
      return 'Outline';
    case 'reduce': {
      const sec = lookup.outlineSectionsById.get(task.refId);
      if (sec) {
        return `Reduce, ${sec.title}`;
      }
      return `Reduce, Seksi ${lookup.fallbackOrder}`;
    }
  }
}

function formatModePathLabel(modePath?: RequestModePath): string {
  if (modePath === 'schema') return 'skema (responseJsonSchema)';
  if (modePath === 'json_fallback') return 'fallback JSON (tanpa responseJsonSchema)';
  if (modePath === 'text') return 'teks';
  return '-';
}

function formatThinkingSummary(cfg?: ThinkingConfigInput | null): string {
  if (!cfg) return 'tanpa thinkingConfig';
  if (cfg.thinkingBudget !== undefined) return `thinkingBudget=${cfg.thinkingBudget}`;
  if (cfg.thinkingLevel !== undefined) return `thinkingLevel=${cfg.thinkingLevel}`;
  return JSON.stringify(cfg);
}

function formatSentParamsSummary(sent?: SentParamsSummary, modePath?: RequestModePath): string {
  if (!sent) return formatModePathLabel(modePath);
  const parts: string[] = [];
  if (sent.variantLabel) parts.push(sent.variantLabel);
  parts.push(sent.hasSchema ? 'responseJsonSchema=true' : 'responseJsonSchema=false');
  parts.push(formatThinkingSummary(sent.thinkingConfig));
  if (sent.maxOutputTokens !== undefined) parts.push(`maxOutputTokens=${sent.maxOutputTokens}`);
  if (sent.temperature !== undefined) parts.push(`temperature=${sent.temperature}`);
  return parts.join(', ');
}

export function formatTaskDiagnosticsText(task: TaskRecord): string {
  const d = task.diagnostics;
  const lines: string[] = [
    `Task: ${task.label ?? task.refId} (${task.id})`,
    `Fase: ${task.phase}`,
    `Percobaan: ${task.attempts}`,
    `Model: ${d?.model ?? '-'}`,
    `Jalur: ${formatModePathLabel(d?.modePath)}`,
    `Varian parameter: ${formatSentParamsSummary(d?.sentParams, d?.modePath)}`,
    `Status HTTP: ${d?.httpStatus ?? task.lastErrorStatus ?? '-'}`,
    `Status/Kode Google: ${d?.googleStatus ?? task.lastErrorKind ?? '-'}`,
    `finishReason: ${d?.finishReason ?? '-'}`,
    `usageMetadata: promptTokenCount=${d?.promptTokenCount ?? 0}, candidatesTokenCount=${d?.candidatesTokenCount ?? 0}, thoughtsTokenCount=${d?.thoughtsTokenCount ?? 0}`,
    `Ukuran permintaan: ${d?.requestChars !== undefined ? `${d.requestChars} karakter` : '-'}`,
    `Pesan API: ${redactApiKey(d?.apiMessage ?? task.error ?? '-')}`,
  ];
  if (d?.fallbackApiMessage) {
    lines.push(`Pesan Fallback JSON: ${redactApiKey(d.fallbackApiMessage)}`);
  }
  if (d?.errorDetails) {
    lines.push(`error.details: ${redactApiKey(d.errorDetails)}`);
  }
  if (d?.attemptedVariants && d.attemptedVariants.length > 0) {
    lines.push('Riwayat varian yang dicoba:');
    for (const v of d.attemptedVariants) {
      const det = v.errorDetails ? ` [details: ${redactApiKey(v.errorDetails)}]` : '';
      lines.push(
        `  - ${v.label} (HTTP ${v.httpStatus ?? '-'}): ${redactApiKey(v.apiMessage ?? '-')}${det}`,
      );
    }
  }
  return redactApiKey(lines.join('\n'));
}

export const TaskStatusChip: React.FC<{
  status: TaskStatus;
  onRetry?: () => void;
  taskLabel?: string;
}> = ({ status, onRetry, taskLabel }) => {
  switch (status) {
    case 'pending':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium text-status-pending bg-app border border-line">
          <Clock size={12} />
          <span>Menunggu</span>
        </span>
      );
    case 'running':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium text-status-generating bg-status-generating/10 border border-status-generating/30">
          <Loader2 size={12} className="animate-spin" />
          <span>Memproses</span>
        </span>
      );
    case 'done':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium text-status-done bg-status-done/10 border border-status-done/30">
          <CheckCircle2 size={12} />
          <span>Selesai</span>
        </span>
      );
    case 'skipped':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium text-muted bg-app border border-line">
          <MinusCircle size={12} />
          <span>Dilewati</span>
        </span>
      );
    case 'error':
      return (
        <button
          type="button"
          onClick={onRetry}
          aria-label={taskLabel ? `Gagal — Coba lagi ${taskLabel}` : 'Gagal — Coba lagi'}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium text-status-error bg-status-error/10 border border-status-error/40 hover:bg-status-error/20 transition-colors"
        >
          <AlertCircle size={12} />
          <span>Gagal — Coba lagi</span>
          <RotateCcw size={11} className="ml-0.5" />
        </button>
      );
  }
};

export const PipelinePanel: React.FC<PipelinePanelProps> = ({
  projectId,
  providerOverride,
}) => {
  const setSettingsOpen = useUIStore((s) => s.setSettingsOpen);
  const [orchState, setOrchState] = useState<OrchestratorState>(() =>
    defaultOrchestrator.getState(),
  );
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [expandedDiagnosticsIds, setExpandedDiagnosticsIds] = useState<Record<string, boolean>>({});
  const [copiedTaskId, setCopiedTaskId] = useState<string | null>(null);

  useEffect(() => {
    return defaultOrchestrator.subscribe(setOrchState);
  }, []);

  const tasks =
    useLiveQuery(() => tasksRepo.listByProject(projectId), [projectId]) ?? [];
  const hasActiveCountdown =
    Boolean(orchState.rateLimitUntil) ||
    tasks.some((t) => typeof t.retryUntil === 'number');

  useEffect(() => {
    if (!hasActiveCountdown) return;
    const id = setInterval(() => {
      setNowTick(Date.now());
    }, 250);
    return () => clearInterval(id);
  }, [hasActiveCountdown]);

  const countdownSec =
    orchState.rateLimitUntil && orchState.rateLimitUntil > nowTick
      ? Math.ceil((orchState.rateLimitUntil - nowTick) / 1000)
      : null;

  const estimate =
    useLiveQuery(() => computePreflightEstimate(projectId), [projectId]) ?? EMPTY_ESTIMATE;
  const ledger = useLiveQuery(() => usageRepo.totalsByPhase(projectId), [projectId]);
  const sources =
    useLiveQuery(() => sourcesRepo.listByProject(projectId), [projectId]) ?? [];
  const pages =
    useLiveQuery(() => pagesRepo.all(), [projectId]) ?? [];
  const chunks =
    useLiveQuery(() => chunksRepo.listByProject(projectId), [projectId]) ?? [];
  const outline = useLiveQuery(() => outlinesRepo.getForProject(projectId), [projectId]);

  const pagesById = new Map(pages.map((p) => [p.id, p]));
  const sourcesById = new Map(sources.map((s) => [s.id, s]));
  const outlineSectionsById = new Map(
    (outline?.sections ?? []).map((sec) => [sec.id, sec]),
  );

  const resolveProvider = async (): Promise<AIProvider | null> => {
    if (providerOverride) return providerOverride;
    const apiKey = (await settingsRepo.get('apiKey'))?.trim() ?? '';
    if (!apiKey) {
      setInlineError(
        'API key belum diatur. Buka Pengaturan untuk memasukkan Gemini API key terlebih dahulu.',
      );
      return null;
    }
    return new GeminiProvider(apiKey);
  };

  const handleStartPipeline = async () => {
    setInlineError(null);
    const provider = await resolveProvider();
    if (!provider) return;

    void defaultOrchestrator.run({
      projectId,
      provider,
    });
  };

  const handleRetryTask = async (task: TaskRecord) => {
    setInlineError(null);
    await resetTaskToPending(task.id);
    if (!orchState.isRunning) {
      const provider = await resolveProvider();
      if (!provider) return;
      void defaultOrchestrator.run({
        projectId,
        provider,
      });
    }
  };

  const handleDisableVisionPage = async (task: TaskRecord) => {
    setInlineError(null);
    await disableVisionPageAndSkipTask(task.id, task.refId);
  };

  const handleResetPhase = async (phase: TaskPhase) => {
    setInlineError(null);
    await resetPhaseToPending(projectId, phase);
  };

  const toggleDiagnostics = (taskId: string) => {
    setExpandedDiagnosticsIds((prev) => ({
      ...prev,
      [taskId]: !prev[taskId],
    }));
  };

  const handleCopyDiagnostics = async (task: TaskRecord) => {
    const text = formatTaskDiagnosticsText(task);
    try {
      await navigator.clipboard?.writeText(text);
    } catch {
      // Clipboard may be unavailable in some environments
    }
    setCopiedTaskId(task.id);
    setTimeout(() => {
      setCopiedTaskId((curr) => (curr === task.id ? null : curr));
    }, 1500);
  };

  return (
    <div className="p-4 md:p-6 max-w-4xl mx-auto w-full space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
        <div>
          <h2 className="text-[15px] font-semibold text-fg">Alur Pipeline AI (Map-Reduce)</h2>
          <p className="text-[12px] text-muted">
            Setiap hasil tugas langsung disimpan ke IndexedDB begitu lolos validasi skema.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {orchState.isRunning && !orchState.isPaused && (
            <button
              type="button"
              onClick={() => defaultOrchestrator.pause('Dijeda oleh pengguna.')}
              className="h-8 px-3 border border-line rounded-md text-[12px] font-medium hover:bg-surface inline-flex items-center gap-1.5"
            >
              <Pause size={13} />
              <span>Jeda</span>
            </button>
          )}

          {orchState.isPaused && (
            <button
              type="button"
              onClick={() => defaultOrchestrator.resume()}
              className="h-8 px-3 bg-primary text-primary-fg rounded-md text-[12px] font-medium inline-flex items-center gap-1.5"
            >
              <Play size={13} />
              <span>Lanjutkan</span>
            </button>
          )}

          {(orchState.isRunning || orchState.isPaused) && (
            <button
              type="button"
              onClick={() => defaultOrchestrator.cancel()}
              className="h-8 px-3 border border-status-error/40 text-status-error rounded-md text-[12px] font-medium hover:bg-status-error/10 inline-flex items-center gap-1.5"
            >
              <Square size={13} />
              <span>Batalkan</span>
            </button>
          )}
        </div>
      </div>

      {inlineError && (
        <div
          role="alert"
          className="p-3 rounded-md border border-status-error/40 bg-status-error/10 text-status-error text-[12px] flex items-center justify-between gap-2"
        >
          <span>{inlineError}</span>
          {inlineError.includes('Pengaturan') && (
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="underline font-medium shrink-0"
            >
              Buka Pengaturan
            </button>
          )}
        </div>
      )}

      {orchState.pauseReason && (
        <div
          role="alert"
          className="p-3 rounded-md border border-status-warning/40 bg-status-warning/10 text-status-warning text-[12px] flex items-center justify-between gap-2"
        >
          <span>{orchState.pauseReason}</span>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="underline font-medium shrink-0"
          >
            Pengaturan
          </button>
        </div>
      )}

      {countdownSec !== null && countdownSec > 0 && (
        <div
          role="status"
          className="p-3 rounded-md border border-status-warning/40 bg-status-warning/10 text-status-warning text-[12px] flex items-center gap-2 font-mono"
        >
          <Timer size={14} className="shrink-0" />
          <span>Batas permintaan tercapai. Mencoba lagi dalam {countdownSec} dtk.</span>
        </div>
      )}

      <PreflightPanel
        estimate={estimate}
        isRunning={orchState.isRunning}
        onConfirmStart={() => void handleStartPipeline()}
      />

      {/* Daftar Fase & Task */}
      <section className="space-y-3" aria-label="Daftar Fase Pipeline">
        {PHASE_ORDER.map((phase) => {
          const phaseTasks = tasks.filter((t) => t.phase === phase);
          const doneCount = phaseTasks.filter((t) => t.status === 'done').length;
          const skippedCount = phaseTasks.filter((t) => t.status === 'skipped').length;
          const totalCount = phaseTasks.length;

          return (
            <div
              key={phase}
              className="bg-surface border border-line rounded-md p-3.5 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-fg">{PHASE_TITLES[phase]}</span>
                <div className="flex items-center gap-2">
                  {phaseTasks.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleResetPhase(phase)}
                      disabled={orchState.isRunning}
                      aria-label={`Ulangi fase ini (${phase})`}
                      className="h-7 px-2.5 rounded border border-line bg-app hover:bg-surface text-[11px] font-medium text-fg inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <RotateCcw size={11} />
                      <span>Ulangi fase ini</span>
                    </button>
                  )}
                  <span className="text-[12px] font-mono text-muted tabular-nums">
                    {doneCount} / {totalCount} tugas selesai
                    {skippedCount > 0 ? ` (${skippedCount} dilewati)` : ''}
                  </span>
                </div>
              </div>

              {phase === 'vision' && orchState.visionSkippedSummary && (
                <div className="text-[11px] text-status-warning bg-status-warning/10 border border-status-warning/30 rounded px-2.5 py-1.5">
                  {orchState.visionSkippedSummary}
                </div>
              )}

              {phaseTasks.length === 0 ? (
                <p className="text-[12px] text-muted">Belum ada tugas yang dijadwalkan.</p>
              ) : (
                <ul className="divide-y divide-line/60">
                  {phaseTasks.map((task, idx) => {
                    const displayLabel = resolveTaskDisplayLabel(task, {
                      pagesById,
                      sourcesById,
                      chunks,
                      outlineSectionsById,
                      fallbackOrder: idx + 1,
                    });

                    const taskWaitSec =
                      task.retryUntil && task.retryUntil > nowTick
                        ? Math.ceil((task.retryUntil - nowTick) / 1000)
                        : null;

                    const isTransientNetworkOrServer =
                      task.lastErrorKind === 'server' || task.lastErrorKind === 'network';

                    const retryDetailParts: string[] = [];
                    if (task.lastErrorKind) {
                      retryDetailParts.push(
                        task.lastErrorStatus
                          ? `${task.lastErrorKind} (HTTP ${task.lastErrorStatus})`
                          : task.lastErrorKind,
                      );
                    }
                    if (task.lastErrorMessage) {
                      retryDetailParts.push(redactApiKey(task.lastErrorMessage));
                    } else if (isTransientNetworkOrServer) {
                      retryDetailParts.push('Gangguan sementara');
                    }
                    const retryReasonText =
                      retryDetailParts.length > 0
                        ? retryDetailParts.join(': ')
                        : redactApiKey(task.error ?? '');

                    const showRetryBadge =
                      (task.status === 'running' || task.status === 'error') &&
                      task.attempts > 1 &&
                      retryReasonText.length > 0;

                    const isDiagExpanded = Boolean(expandedDiagnosticsIds[task.id]);
                    const diag = task.diagnostics;

                    return (
                      <li
                        key={task.id}
                        className="py-2 flex flex-col gap-1.5 text-[12px]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-col gap-0.5 min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span
                                title={task.refId}
                                className="font-medium text-fg truncate max-w-[340px]"
                              >
                                {displayLabel}
                              </span>

                              {showRetryBadge && (
                                <span className="text-[11px] font-mono text-status-warning">
                                  (percobaan #{task.attempts} — {retryReasonText}
                                  {taskWaitSec !== null && taskWaitSec > 0
                                    ? ` • menunggu ${taskWaitSec} dtk`
                                    : ''}
                                  )
                                </span>
                              )}
                            </div>

                            {task.error && (
                              <span className="text-[11px] text-status-error">
                                {redactApiKey(task.error)}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {task.status === 'error' && (
                              <button
                                type="button"
                                onClick={() => toggleDiagnostics(task.id)}
                                aria-expanded={isDiagExpanded}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium text-muted hover:text-fg bg-app border border-line transition-colors"
                              >
                                {isDiagExpanded ? (
                                  <ChevronDown size={11} />
                                ) : (
                                  <ChevronRight size={11} />
                                )}
                                <span>Detail teknis</span>
                              </button>
                            )}

                            {task.phase === 'vision' && task.status === 'error' && (
                              <button
                                type="button"
                                onClick={() => void handleDisableVisionPage(task)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium text-fg bg-app border border-line hover:bg-surface transition-colors"
                              >
                                <EyeOff size={11} />
                                <span>Matikan halaman ini</span>
                              </button>
                            )}

                            <TaskStatusChip
                              status={task.status}
                              taskLabel={`${displayLabel} (${task.refId})`}
                              onRetry={() => void handleRetryTask(task)}
                            />
                          </div>
                        </div>

                        {task.status === 'error' && isDiagExpanded && (
                          <div className="p-2.5 rounded border border-line bg-app font-mono text-[11px] text-fg space-y-1.5">
                            <div className="flex items-center justify-between gap-2 pb-1 border-b border-line/60">
                              <span className="font-semibold text-muted">
                                Diagnostik Teknis (Tersanitasi)
                              </span>
                              <button
                                type="button"
                                onClick={() => void handleCopyDiagnostics(task)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-line bg-surface hover:bg-app text-[11px] font-sans font-medium text-fg"
                              >
                                {copiedTaskId === task.id ? (
                                  <>
                                    <Check size={11} className="text-status-done" />
                                    <span>Tersalin</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy size={11} />
                                    <span>Salin detail</span>
                                  </>
                                )}
                              </button>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-0.5">
                              <div>
                                <span className="text-muted">Model: </span>
                                <span>{diag?.model ?? '-'}</span>
                              </div>
                              <div>
                                <span className="text-muted">Jalur: </span>
                                <span>{formatModePathLabel(diag?.modePath)}</span>
                              </div>
                              <div>
                                <span className="text-muted">Status HTTP: </span>
                                <span>{diag?.httpStatus ?? task.lastErrorStatus ?? '-'}</span>
                              </div>
                              <div>
                                <span className="text-muted">Status Google: </span>
                                <span>{diag?.googleStatus ?? task.lastErrorKind ?? '-'}</span>
                              </div>
                              <div>
                                <span className="text-muted">finishReason: </span>
                                <span>{diag?.finishReason ?? '-'}</span>
                              </div>
                              <div>
                                <span className="text-muted">Ukuran permintaan: </span>
                                <span>
                                  {diag?.requestChars !== undefined
                                    ? `${formatNumber(diag.requestChars)} karakter`
                                    : '-'}
                                </span>
                              </div>
                              <div className="sm:col-span-2">
                                <span className="text-muted">Varian parameter: </span>
                                <span>
                                  {formatSentParamsSummary(diag?.sentParams, diag?.modePath)}
                                </span>
                              </div>
                              <div className="sm:col-span-2">
                                <span className="text-muted">usageMetadata: </span>
                                <span>
                                  promptTokenCount={diag?.promptTokenCount ?? 0},{' '}
                                  candidatesTokenCount={diag?.candidatesTokenCount ?? 0},{' '}
                                  thoughtsTokenCount={diag?.thoughtsTokenCount ?? 0}
                                </span>
                              </div>
                              <div className="sm:col-span-2 break-words">
                                <span className="text-muted">Pesan API: </span>
                                <span>{redactApiKey(diag?.apiMessage ?? task.error ?? '-')}</span>
                              </div>
                              {diag?.fallbackApiMessage && (
                                <div className="sm:col-span-2 break-words">
                                  <span className="text-muted">Pesan Fallback JSON: </span>
                                  <span>{redactApiKey(diag.fallbackApiMessage)}</span>
                                </div>
                              )}
                              {diag?.errorDetails && (
                                <div className="sm:col-span-2 break-words">
                                  <span className="text-muted">error.details: </span>
                                  <span>{redactApiKey(diag.errorDetails)}</span>
                                </div>
                              )}
                              {diag?.attemptedVariants && diag.attemptedVariants.length > 0 && (
                                <div className="sm:col-span-2 pt-1 border-t border-line/50 space-y-0.5">
                                  <div className="text-muted font-semibold">
                                    Varian yang dicoba ({diag.attemptedVariants.length}):
                                  </div>
                                  {diag.attemptedVariants.map((v, vIdx) => (
                                    <div key={`${v.id}-${vIdx}`} className="break-words pl-2">
                                      <span className="text-fg">{v.label}</span>{' '}
                                      <span className="text-muted">
                                        (HTTP {v.httpStatus ?? '-'}):
                                      </span>{' '}
                                      <span>{redactApiKey(v.apiMessage ?? '-')}</span>
                                      {v.errorDetails && (
                                        <span className="text-muted">
                                          {' '}
                                          [details: {redactApiKey(v.errorDetails)}]
                                        </span>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </section>

      {orchState.warnings.length > 0 && (
        <section
          aria-label="Peringatan Rekonsiliasi Outline"
          className="p-3 bg-surface border border-status-warning/40 rounded-md space-y-1 text-[12px]"
        >
          <div className="font-semibold text-status-warning">Catatan Penyesuaian Alur</div>
          <ul className="list-disc pl-4 text-muted space-y-0.5">
            {orchState.warnings.map((w, idx) => (
              <li key={idx}>{w}</li>
            ))}
          </ul>
        </section>
      )}

      {/* Ledger Penggunaan Token */}
      <section
        aria-label="Ledger Penggunaan Token"
        className="bg-surface border border-line rounded-md p-4 space-y-2.5"
      >
        <h3 className="text-[14px] font-semibold text-fg">Ledger Penggunaan Token</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-[12px] tabular-nums">
            <thead>
              <tr className="border-b border-line text-muted">
                <th className="py-1.5 pr-3 font-medium">Fase</th>
                <th className="py-1.5 px-3 font-medium text-right">Panggilan</th>
                <th className="py-1.5 px-3 font-medium text-right">Token Masuk</th>
                <th className="py-1.5 px-3 font-medium text-right">Token Keluar</th>
                <th className="py-1.5 px-3 font-medium text-right">Token Thinking</th>
                <th className="py-1.5 px-3 font-medium text-right">Token Cache</th>
                <th className="py-1.5 pl-3 font-medium text-right">Waktu</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/60 font-mono">
              {PHASE_ORDER.map((phase) => {
                const row: UsageTotals = ledger?.[phase] ?? {
                  calls: 0,
                  inputTokens: 0,
                  outputTokens: 0,
                  cachedTokens: 0,
                  thoughtsTokens: 0,
                  ms: 0,
                };
                return (
                  <tr key={phase}>
                    <td className="py-1.5 pr-3 font-sans capitalize text-fg">{phase}</td>
                    <td className="py-1.5 px-3 text-right">{row.calls}</td>
                    <td className="py-1.5 px-3 text-right">{formatNumber(row.inputTokens)}</td>
                    <td className="py-1.5 px-3 text-right">{formatNumber(row.outputTokens)}</td>
                    <td className="py-1.5 px-3 text-right">{formatNumber(row.thoughtsTokens)}</td>
                    <td className="py-1.5 px-3 text-right">{formatNumber(row.cachedTokens)}</td>
                    <td className="py-1.5 pl-3 font-right text-right">
                      {(row.ms / 1000).toFixed(1)} dtk
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
