import { nanoid } from 'nanoid';
import { OUTPUT_CAPS } from '../../config/limits';
import {
  DEFAULT_MODEL_MODE,
  FALLBACK_FREE_MAP_MODEL,
  FALLBACK_MAP_MODEL,
  FALLBACK_REDUCE_MODEL,
  getConcurrencyForMode,
  type ModelMode,
} from '../../config/models';
import {
  chunksRepo,
  nodesRepo,
  outlinesRepo,
  pagesRepo,
  projectsRepo,
  recoverCrashedTasks,
  sectionsRepo,
  settingsRepo,
  sourcesRepo,
  tasksRepo,
  usageRepo,
} from '../../db/repos';
import type {
  NodeRecord,
  OutlineSection,
  PageRecord,
  TaskPhase,
  TaskRecord,
} from '../../db/types';
import { estimateTokens } from '../../lib/tokens';
import { recordCalibrationObservation } from '../calibrate';
import { TIER_UNAVAILABLE_MESSAGE } from '../gemini';
import { TaskPool } from '../pool';
import { PROMPT_VERSION } from '../prompts';
import {
  ProviderError,
  redactApiKey,
  type AIProvider,
  type GenerateRequest,
  type GenerateResult,
  type Part,
  type RequestModePath,
  type TaskDiagnostics,
  type TextRequest,
  type Usage,
} from '../provider';
import { withRetry, type RetryOptions } from '../retry';
import { runMapForChunk } from './map';
import { runOutlinePhase } from './outline';
import {
  extractCoveredTermsFromNodes,
  extractCoveredTermsFromSections,
  runReduceForSection,
} from './reduce';
import { rejoinVisionSourcesToChunks, runVisionForPage } from './vision';

export interface PhaseEstimate {
  phase: TaskPhase;
  model: string;
  requests: number;
  cachedRequests: number;
  estimatedInputTokens: number;
  maxOutputTokensPerRequest: number;
  totalMaxOutputTokens: number;
}

export interface PreflightEstimate {
  modelMode: ModelMode;
  modelsByPhase: Record<TaskPhase, string>;
  phases: Record<TaskPhase, PhaseEstimate>;
  visionPagesCount: number;
  rawTokens: number;
  cleanTokens: number;
  savedTokens: number;
  savingsPercent: number;
  totalRequests: number;
  totalEstimatedInputTokens: number;
  totalMaxOutputTokens: number;
}

export async function resolveEffectiveModels(): Promise<{
  modelMode: ModelMode;
  mapModel: string;
  reduceModel: string;
  visionModel: string;
}> {
  const modelMode = await settingsRepo.getOr('modelMode', DEFAULT_MODEL_MODE);
  const defaultMap = modelMode === 'free' ? FALLBACK_FREE_MAP_MODEL : FALLBACK_MAP_MODEL;
  const defaultReduce = modelMode === 'free' ? FALLBACK_MAP_MODEL : FALLBACK_REDUCE_MODEL;
  const mapModel = await settingsRepo.getOr('mapModel', defaultMap);
  const reduceModel = await settingsRepo.getOr('reduceModel', defaultReduce);
  const visionModel = await settingsRepo.getOr('visionModel', mapModel);
  return { modelMode, mapModel, reduceModel, visionModel };
}

export async function computePreflightEstimate(projectId: string): Promise<PreflightEstimate> {
  const sources = (await sourcesRepo.listByProject(projectId)).filter((s) => s.enabled);
  const enabledSourceIds = new Set(sources.map((s) => s.id));
  const { modelMode, mapModel, reduceModel, visionModel } = await resolveEffectiveModels();

  let rawTokens = 0;
  let cleanTokens = 0;
  let visionPagesCount = 0;

  for (const source of sources) {
    rawTokens += source.rawTokens;
    cleanTokens += source.cleanTokens;
    const pages = await pagesRepo.listBySource(source.id);
    for (const p of pages) {
      if (p.enabled && (p.needsVision || p.visionMarked) && !p.visionText?.trim()) {
        visionPagesCount += 1;
      }
    }
  }

  const allChunks = (await chunksRepo.listByProject(projectId)).filter((c) =>
    enabledSourceIds.has(c.sourceId),
  );

  let cachedChunks = 0;
  let uncachedMapInputTokens = 0;
  for (const chunk of allChunks) {
    const cached = await nodesRepo.findCached(chunk.hash, PROMPT_VERSION, mapModel);
    if (cached.length > 0) {
      cachedChunks += 1;
    } else {
      uncachedMapInputTokens += chunk.tokens + 180;
    }
  }

  const mapRequests = allChunks.length - cachedChunks;
  const existingOutline = await outlinesRepo.getForProject(projectId);
  const estimatedSections =
    existingOutline && existingOutline.sections.length > 0
      ? existingOutline.sections.length
      : allChunks.length > 0 || visionPagesCount > 0
        ? Math.max(3, Math.min(12, Math.ceil((allChunks.length + visionPagesCount) / 2)))
        : 0;

  const outlineRequests = allChunks.length > 0 || visionPagesCount > 0 ? 1 : 0;
  const outlineInputTokens =
    outlineRequests > 0 ? Math.max(250, (allChunks.length + visionPagesCount) * 120) : 0;

  const reduceRequests = estimatedSections;
  const reduceInputTokens =
    reduceRequests > 0 ? Math.max(600, Math.round(cleanTokens * 0.25) + reduceRequests * 350) : 0;

  const modelsByPhase: Record<TaskPhase, string> = {
    vision: visionModel,
    map: mapModel,
    outline: reduceModel,
    reduce: reduceModel,
  };

  const visionEstimate: PhaseEstimate = {
    phase: 'vision',
    model: visionModel,
    requests: visionPagesCount,
    cachedRequests: 0,
    estimatedInputTokens: visionPagesCount * 320,
    maxOutputTokensPerRequest: OUTPUT_CAPS.mapTokens,
    totalMaxOutputTokens: visionPagesCount * OUTPUT_CAPS.mapTokens,
  };

  const mapEstimate: PhaseEstimate = {
    phase: 'map',
    model: mapModel,
    requests: mapRequests,
    cachedRequests: cachedChunks,
    estimatedInputTokens: uncachedMapInputTokens,
    maxOutputTokensPerRequest: OUTPUT_CAPS.mapTokens,
    totalMaxOutputTokens: mapRequests * OUTPUT_CAPS.mapTokens,
  };

  const outlineEstimate: PhaseEstimate = {
    phase: 'outline',
    model: reduceModel,
    requests: outlineRequests,
    cachedRequests: 0,
    estimatedInputTokens: outlineInputTokens,
    maxOutputTokensPerRequest: OUTPUT_CAPS.mapTokens,
    totalMaxOutputTokens: outlineRequests * OUTPUT_CAPS.mapTokens,
  };

  const reduceEstimate: PhaseEstimate = {
    phase: 'reduce',
    model: reduceModel,
    requests: reduceRequests,
    cachedRequests: 0,
    estimatedInputTokens: reduceInputTokens,
    maxOutputTokensPerRequest: OUTPUT_CAPS.reduceTokens,
    totalMaxOutputTokens: reduceRequests * OUTPUT_CAPS.reduceTokens,
  };

  const savedTokens = Math.max(0, rawTokens - cleanTokens);
  const savingsPercent = rawTokens > 0 ? Math.round((savedTokens / rawTokens) * 100) : 0;

  const phases: Record<TaskPhase, PhaseEstimate> = {
    vision: visionEstimate,
    map: mapEstimate,
    outline: outlineEstimate,
    reduce: reduceEstimate,
  };

  const totalRequests =
    visionEstimate.requests +
    mapEstimate.requests +
    outlineEstimate.requests +
    reduceEstimate.requests;
  const totalEstimatedInputTokens =
    visionEstimate.estimatedInputTokens +
    mapEstimate.estimatedInputTokens +
    outlineEstimate.estimatedInputTokens +
    reduceEstimate.estimatedInputTokens;
  const totalMaxOutputTokens =
    visionEstimate.totalMaxOutputTokens +
    mapEstimate.totalMaxOutputTokens +
    outlineEstimate.totalMaxOutputTokens +
    reduceEstimate.totalMaxOutputTokens;

  return {
    modelMode,
    modelsByPhase,
    phases,
    visionPagesCount,
    rawTokens,
    cleanTokens,
    savedTokens,
    savingsPercent,
    totalRequests,
    totalEstimatedInputTokens,
    totalMaxOutputTokens,
  };
}

export function buildTaskId(projectId: string, phase: TaskPhase, refId: string): string {
  return `${projectId}:${phase}:${refId}`;
}

export interface OrchestratorState {
  isRunning: boolean;
  isPaused: boolean;
  currentPhase: TaskPhase | null;
  pauseReason: string | null;
  rateLimitUntil: number | null;
  warnings: string[];
  visionSkippedSummary: string | null;
}

export interface RunPipelineOptions {
  projectId: string;
  provider: AIProvider;
  modelMode?: ModelMode;
  mapModel?: string;
  reduceModel?: string;
  visionModel?: string;
  retryOptions?: Omit<RetryOptions, 'signal' | 'onRetry'>;
  renderPdfPage?: (buffer: ArrayBuffer, pageIndex: number) => Promise<ArrayBuffer>;
  onStateChange?: (state: OrchestratorState) => void;
  /** Optional hook for testing mid-run crash/interruption after N completed tasks. */
  stopAfterCompletedTasks?: number;
}

function estimatePartsTokens(system: string, parts: Part[]): number {
  const combined = [
    system,
    ...parts.map((p) => (p.kind === 'text' ? p.text : '')),
  ].join('\n');
  const imageTokens = parts.filter((p) => p.kind === 'image').length * 258;
  return estimateTokens(combined) + imageTokens;
}

/**
 * Wraps an `AIProvider` for a specific task so that every `generateStructured` and `generateText` call:
 * 1. Waits if the active `TaskPool` is paused,
 * 2. Executes with `withRetry` and persists retry diagnostics (`lastErrorKind`, `lastErrorStatus`,
 *    `lastErrorMessage`, `retryUntil`) on the `TaskRecord`,
 * 3. Pauses the orchestrator immediately on `'auth'` or `'quota'` (including tier-unavailable) errors,
 * 4. Appends the call's token usage to the `usage` ledger table and updates token calibration.
 */
function createManagedProvider(args: {
  base: AIProvider;
  projectId: string;
  phase: TaskPhase;
  taskId?: string;
  pool: TaskPool;
  retryOptions?: Omit<RetryOptions, 'signal' | 'onRetry'>;
  onRateLimitWait: (waitMs: number) => void;
  onAuthOrQuotaError: (err: ProviderError) => void;
}): AIProvider {
  const {
    base,
    projectId,
    phase,
    taskId,
    pool,
    retryOptions,
    onRateLimitWait,
    onAuthOrQuotaError,
  } = args;

  const recordUsageAndCalibrate = async (
    model: string,
    system: string,
    parts: Part[],
    usage: Usage,
    ms: number,
  ) => {
    await usageRepo.append({
      id: nanoid(),
      projectId,
      phase,
      model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedTokens: usage.cachedTokens,
      thoughtsTokens: usage.thoughtsTokens ?? 0,
      ms,
      at: Date.now(),
    });
    const estimatedInput = estimatePartsTokens(system, parts);
    if (usage.inputTokens > 0 && estimatedInput > 0) {
      await recordCalibrationObservation(usage.inputTokens, estimatedInput);
    }
  };

  const handleRetryCallback = ({
    attempt,
    waitMs,
    error,
  }: {
    attempt: number;
    waitMs: number;
    error: ProviderError;
  }) => {
    if (error.kind === 'rate_limit') {
      onRateLimitWait(waitMs);
    }
    if (taskId) {
      void tasksRepo.recordRetry(taskId, {
        attempt,
        waitMs,
        kind: error.kind,
        status: error.status,
        message: error.message,
        diagnostics: error.diagnostics,
      });
    }
  };

  return {
    id: base.id,
    async generateStructured<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      return withRetry(
        async () => {
          await pool.waitIfPaused(req.signal);
          const start = Date.now();
          try {
            const res = await base.generateStructured(req);
            const ms = Date.now() - start;
            await recordUsageAndCalibrate(req.model, req.system, req.parts, res.usage, ms);
            return res;
          } catch (err: unknown) {
            if (
              err instanceof ProviderError &&
              (err.kind === 'auth' || err.kind === 'quota')
            ) {
              onAuthOrQuotaError(err);
            }
            throw err;
          }
        },
        {
          ...retryOptions,
          signal: req.signal,
          onRetry: handleRetryCallback,
        },
      );
    },
    async generateText(req: TextRequest): Promise<{ text: string; usage: Usage }> {
      return withRetry(
        async () => {
          await pool.waitIfPaused(req.signal);
          const start = Date.now();
          try {
            const res = await base.generateText(req);
            const ms = Date.now() - start;
            await recordUsageAndCalibrate(req.model, req.system, req.parts, res.usage, ms);
            return res;
          } catch (err: unknown) {
            if (
              err instanceof ProviderError &&
              (err.kind === 'auth' || err.kind === 'quota')
            ) {
              onAuthOrQuotaError(err);
            }
            throw err;
          }
        },
        {
          ...retryOptions,
          signal: req.signal,
          onRetry: handleRetryCallback,
        },
      );
    },
    countTokens: (model, parts) => base.countTokens(model, parts),
    listModels: () => base.listModels(),
    ...(base.createCache ? { createCache: (cArgs) => base.createCache!(cArgs) } : {}),
    ...(base.deleteCache ? { deleteCache: (name) => base.deleteCache!(name) } : {}),
  };
}

function buildTaskDiagnosticsFromError(
  err: unknown,
  model: string,
  defaultModePath: RequestModePath,
  requestChars?: number,
): TaskDiagnostics {
  const message = redactApiKey(err instanceof Error ? err.message : String(err));
  if (err instanceof ProviderError) {
    return {
      ...(err.status !== undefined ? { httpStatus: err.status } : {}),
      apiMessage: message,
      model,
      modePath: defaultModePath,
      ...(requestChars !== undefined ? { requestChars } : {}),
      at: Date.now(),
      ...err.diagnostics,
    };
  }
  return {
    apiMessage: message,
    model,
    modePath: defaultModePath,
    ...(requestChars !== undefined ? { requestChars } : {}),
    at: Date.now(),
  };
}

async function getOrCreateTask(
  projectId: string,
  phase: TaskPhase,
  refId: string,
  label: string,
): Promise<TaskRecord> {
  const id = buildTaskId(projectId, phase, refId);
  const existing = await tasksRepo.get(id);
  if (existing) {
    if (existing.label !== label) {
      const updated = { ...existing, label, updatedAt: Date.now() };
      await tasksRepo.put(updated);
      return updated;
    }
    return existing;
  }
  const now = Date.now();
  const created: TaskRecord = {
    id,
    projectId,
    phase,
    status: 'pending',
    refId,
    label,
    attempts: 0,
    createdAt: now,
    updatedAt: now,
  };
  await tasksRepo.put(created);
  return created;
}

export class PipelineOrchestrator {
  private activePool: TaskPool | null = null;
  private cancelled = false;
  private state: OrchestratorState = {
    isRunning: false,
    isPaused: false,
    currentPhase: null,
    pauseReason: null,
    rateLimitUntil: null,
    warnings: [],
    visionSkippedSummary: null,
  };
  private readonly listeners = new Set<(state: OrchestratorState) => void>();

  getState(): OrchestratorState {
    return { ...this.state, warnings: [...this.state.warnings] };
  }

  subscribe(listener: (state: OrchestratorState) => void): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private updateState(patch: Partial<OrchestratorState>, cb?: (s: OrchestratorState) => void): void {
    this.state = { ...this.state, ...patch };
    const snap = this.getState();
    cb?.(snap);
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  pause(reason?: string): void {
    this.activePool?.pause();
    this.updateState({
      isPaused: true,
      pauseReason: reason ?? null,
    });
  }

  resume(): void {
    this.updateState({
      isPaused: false,
      pauseReason: null,
    });
    this.activePool?.resume();
  }

  cancel(): void {
    this.cancelled = true;
    this.activePool?.cancel();
    this.updateState({
      isRunning: false,
      isPaused: false,
      currentPhase: null,
      pauseReason: null,
      rateLimitUntil: null,
    });
  }

  async run(options: RunPipelineOptions): Promise<void> {
    const { projectId, provider } = options;
    this.cancelled = false;

    // Crash recovery: reset any leftover 'running' tasks to 'pending'
    await recoverCrashedTasks();

    const project = await projectsRepo.get(projectId);
    if (!project) {
      throw new Error(`Proyek tidak ditemukan: ${projectId}`);
    }

    const effective = await resolveEffectiveModels();
    const modelMode = options.modelMode ?? effective.modelMode;
    const mapModel = options.mapModel ?? effective.mapModel;
    const reduceModel = options.reduceModel ?? effective.reduceModel;
    const visionModel = options.visionModel ?? effective.visionModel;
    const concurrency = getConcurrencyForMode(modelMode);

    this.updateState(
      {
        isRunning: true,
        isPaused: false,
        currentPhase: 'vision',
        pauseReason: null,
        rateLimitUntil: null,
        warnings: [],
        visionSkippedSummary: null,
      },
      options.onStateChange,
    );

    let completedInThisRun = 0;
    const checkStopHook = () => {
      if (this.cancelled) {
        throw new ProviderError('aborted', 'Pipeline dibatalkan oleh pengguna.');
      }
      if (
        options.stopAfterCompletedTasks !== undefined &&
        completedInThisRun >= options.stopAfterCompletedTasks
      ) {
        this.cancelled = true;
        throw new ProviderError('aborted', 'Simulasi interupsi tengah jalan.');
      }
    };

    const handleRateLimitWait = (waitMs: number) => {
      this.updateState(
        { rateLimitUntil: Date.now() + waitMs },
        options.onStateChange,
      );
    };

    const handleAuthOrQuota = (err: ProviderError) => {
      let msg: string;
      if (
        err.message === TIER_UNAVAILABLE_MESSAGE ||
        err.message.includes('tidak tersedia di tier gratis')
      ) {
        msg = TIER_UNAVAILABLE_MESSAGE;
      } else if (err.kind === 'auth') {
        msg =
          'API key tidak valid atau ditolak. Periksa API key di Pengaturan lalu klik Lanjutkan.';
      } else {
        msg =
          'Kuota API habis. Periksa batas kuota atau tagihan akun Google AI Studio Anda.';
      }
      this.activePool?.pause();
      this.updateState(
        {
          isPaused: true,
          pauseReason: msg,
        },
        options.onStateChange,
      );
    };

    try {
      // =========================================================================
      // PHASE 1: VISION
      // =========================================================================
      const enabledSources = (await sourcesRepo.listByProject(projectId)).filter((s) => s.enabled);
      const enabledSourceIds = new Set(enabledSources.map((s) => s.id));
      const sourceNameById = new Map(enabledSources.map((s) => [s.id, s.name]));

      const visionPages: PageRecord[] = [];
      const skippedVisionLabels: string[] = [];

      for (const source of enabledSources) {
        const pages = await pagesRepo.listBySource(source.id);
        for (const p of pages) {
          if (p.needsVision || p.visionMarked) {
            if (!p.enabled) {
              skippedVisionLabels.push(`hal. ${p.index} (${source.name})`);
            } else {
              visionPages.push(p);
            }
          }
        }
      }

      if (visionPages.length > 0) {
        const visionPool = new TaskPool(concurrency.vision);
        this.activePool = visionPool;
        if (this.state.isPaused) visionPool.pause();

        const touchedVisionSources = new Set<string>();

        await Promise.all(
          visionPages.map(async (page) => {
            const sourceName = sourceNameById.get(page.sourceId) ?? page.sourceId;
            const taskLabel = `Vision, hal. ${page.index} (${sourceName})`;
            const task = await getOrCreateTask(projectId, 'vision', page.id, taskLabel);

            if (task.status === 'skipped') {
              skippedVisionLabels.push(`hal. ${page.index} (${sourceName})`);
              return;
            }
            if (task.status === 'done' && page.visionText?.trim()) {
              return;
            }
            if (task.status === 'error') {
              await tasksRepo.setStatus(task.id, 'pending', undefined, taskLabel);
            }

            const managedVisionProvider = createManagedProvider({
              base: provider,
              projectId,
              phase: 'vision',
              taskId: task.id,
              pool: visionPool,
              retryOptions: options.retryOptions,
              onRateLimitWait: handleRateLimitWait,
              onAuthOrQuotaError: handleAuthOrQuota,
            });

            await visionPool.schedule(async (signal) => {
              checkStopHook();
              await visionPool.waitIfPaused(signal);
              await tasksRepo.setStatus(task.id, 'running', undefined, taskLabel);
              try {
                const res = await runVisionForPage({
                  page,
                  model: visionModel,
                  provider: managedVisionProvider,
                  signal,
                  renderPdfPage: options.renderPdfPage,
                });
                touchedVisionSources.add(res.sourceId);
                await tasksRepo.setStatus(task.id, 'done', undefined, taskLabel);
                completedInThisRun += 1;
              } catch (err: unknown) {
                if (err instanceof ProviderError && err.kind === 'aborted') {
                  await tasksRepo.setStatus(task.id, 'pending', undefined, taskLabel);
                  throw err;
                }
                const message = redactApiKey(
                  err instanceof Error ? err.message : String(err),
                );
                const diag = buildTaskDiagnosticsFromError(err, visionModel, 'text');
                await tasksRepo.setStatus(task.id, 'error', message, taskLabel, diag);
                skippedVisionLabels.push(`hal. ${page.index} (${sourceName})`);
              }
            });
          }),
        );

        if (touchedVisionSources.size > 0) {
          await rejoinVisionSourcesToChunks(projectId, touchedVisionSources);
        }
      }

      if (skippedVisionLabels.length > 0) {
        const summary = `Vision: ${skippedVisionLabels.length} halaman dilewati (${skippedVisionLabels.join(', ')}). Fase berikutnya tetap dijalankan untuk halaman lain.`;
        this.updateState(
          {
            visionSkippedSummary: summary,
            warnings: [...this.state.warnings, summary],
          },
          options.onStateChange,
        );
      }

      // =========================================================================
      // PHASE 2: MAP
      // =========================================================================
      if (this.cancelled || this.state.isPaused) return;
      this.updateState({ currentPhase: 'map', rateLimitUntil: null }, options.onStateChange);
      const chunks = (await chunksRepo.listByProject(projectId))
        .filter((c) => enabledSourceIds.has(c.sourceId))
        .sort((a, b) =>
          a.sourceId === b.sourceId
            ? a.pageStart - b.pageStart
            : a.sourceId.localeCompare(b.sourceId),
        );

      if (chunks.length > 0) {
        const mapPool = new TaskPool(concurrency.map);
        this.activePool = mapPool;
        if (this.state.isPaused) mapPool.pause();

        await Promise.all(
          chunks.map(async (chunk, chunkIdx) => {
            const taskLabel = `Map, chunk ${chunkIdx + 1} (hal. ${chunk.pageStart}-${chunk.pageEnd})`;
            const task = await getOrCreateTask(projectId, 'map', chunk.id, taskLabel);
            if (task.status === 'done') {
              const existingNodes = await nodesRepo.findCached(
                chunk.hash,
                PROMPT_VERSION,
                mapModel,
              );
              if (existingNodes.some((n) => n.projectId === projectId)) {
                return;
              }
            }
            if (task.status === 'error') {
              await tasksRepo.setStatus(task.id, 'pending', undefined, taskLabel);
            }

            const managedMapProvider = createManagedProvider({
              base: provider,
              projectId,
              phase: 'map',
              taskId: task.id,
              pool: mapPool,
              retryOptions: options.retryOptions,
              onRateLimitWait: handleRateLimitWait,
              onAuthOrQuotaError: handleAuthOrQuota,
            });

            await mapPool.schedule(async (signal) => {
              checkStopHook();
              await mapPool.waitIfPaused(signal);
              await tasksRepo.setStatus(task.id, 'running', undefined, taskLabel);
              try {
                await runMapForChunk({
                  chunk,
                  model: mapModel,
                  provider: managedMapProvider,
                  promptVersion: PROMPT_VERSION,
                  signal,
                });
                await tasksRepo.setStatus(task.id, 'done', undefined, taskLabel);
                completedInThisRun += 1;
              } catch (err: unknown) {
                if (err instanceof ProviderError && err.kind === 'aborted') {
                  await tasksRepo.setStatus(task.id, 'pending', undefined, taskLabel);
                  throw err;
                }
                const message = redactApiKey(
                  err instanceof Error ? err.message : String(err),
                );
                const diag = buildTaskDiagnosticsFromError(
                  err,
                  mapModel,
                  'schema',
                  chunk.text.length,
                );
                await tasksRepo.setStatus(task.id, 'error', message, taskLabel, diag);
              }
            });
          }),
        );
      }

      // =========================================================================
      // PHASE 3: OUTLINE
      // =========================================================================
      if (this.cancelled || this.state.isPaused) return;
      this.updateState({ currentPhase: 'outline', rateLimitUntil: null }, options.onStateChange);
      const projectNodes = (await nodesRepo.listByProject(projectId)).filter((n) =>
        enabledSourceIds.has(n.sourceId),
      );

      if (projectNodes.length === 0) {
        this.updateState(
          { isRunning: false, currentPhase: null },
          options.onStateChange,
        );
        return;
      }

      const outlineLabel = 'Outline';
      const outlineTask = await getOrCreateTask(projectId, 'outline', 'main', outlineLabel);
      let outlineRecord = await outlinesRepo.getForProject(projectId);

      if (outlineTask.status !== 'done' || !outlineRecord || outlineRecord.sections.length === 0) {
        const outlinePool = new TaskPool(concurrency.outline);
        this.activePool = outlinePool;
        if (this.state.isPaused) outlinePool.pause();

        const managedOutlineProvider = createManagedProvider({
          base: provider,
          projectId,
          phase: 'outline',
          taskId: outlineTask.id,
          pool: outlinePool,
          retryOptions: options.retryOptions,
          onRateLimitWait: handleRateLimitWait,
          onAuthOrQuotaError: handleAuthOrQuota,
        });

        await outlinePool.schedule(async (signal) => {
          checkStopHook();
          await outlinePool.waitIfPaused(signal);
          await tasksRepo.setStatus(outlineTask.id, 'running', undefined, outlineLabel);
          try {
            const res = await runOutlinePhase({
              projectId,
              nodes: projectNodes,
              outputLang: project.outputLang,
              model: reduceModel,
              provider: managedOutlineProvider,
              signal,
            });
            outlineRecord = res.outline;
            if (res.warnings.length > 0) {
              this.updateState(
                { warnings: [...this.state.warnings, ...res.warnings] },
                options.onStateChange,
              );
            }
            await tasksRepo.setStatus(outlineTask.id, 'done', undefined, outlineLabel);
            completedInThisRun += 1;
          } catch (err: unknown) {
            if (err instanceof ProviderError && err.kind === 'aborted') {
              await tasksRepo.setStatus(outlineTask.id, 'pending', undefined, outlineLabel);
              throw err;
            }
            const message = redactApiKey(err instanceof Error ? err.message : String(err));
            const diag = buildTaskDiagnosticsFromError(err, reduceModel, 'schema');
            await tasksRepo.setStatus(outlineTask.id, 'error', message, outlineLabel, diag);
            throw err;
          }
        });
      }

      if (!outlineRecord || outlineRecord.sections.length === 0) {
        this.updateState(
          { isRunning: false, currentPhase: null },
          options.onStateChange,
        );
        return;
      }

      // =========================================================================
      // PHASE 4: REDUCE
      // =========================================================================
      if (this.cancelled || this.state.isPaused) return;
      this.updateState({ currentPhase: 'reduce', rateLimitUntil: null }, options.onStateChange);
      const reducePool = new TaskPool(concurrency.reduce);
      this.activePool = reducePool;
      if (this.state.isPaused) reducePool.pause();

      const nodeById = new Map<string, NodeRecord>(projectNodes.map((n) => [n.id, n]));
      const outlineSections = outlineRecord.sections;

      await Promise.all(
        outlineSections.map(async (outlineSec, sectionIndex) => {
          const taskLabel = `Reduce, ${outlineSec.title}`;
          const task = await getOrCreateTask(projectId, 'reduce', outlineSec.id, taskLabel);
          const existingSection = await sectionsRepo.get(outlineSec.id);

          if (task.status === 'done' && existingSection) {
            return;
          }
          if (task.status === 'error') {
            await tasksRepo.setStatus(task.id, 'pending', undefined, taskLabel);
          }

          const managedReduceProvider = createManagedProvider({
            base: provider,
            projectId,
            phase: 'reduce',
            taskId: task.id,
            pool: reducePool,
            retryOptions: options.retryOptions,
            onRateLimitWait: handleRateLimitWait,
            onAuthOrQuotaError: handleAuthOrQuota,
          });

          await reducePool.schedule(async (signal) => {
            checkStopHook();
            await reducePool.waitIfPaused(signal);
            await tasksRepo.setStatus(task.id, 'running', undefined, taskLabel);

            try {
              const sectionNodes = outlineSec.nodeIds
                .map((id) => nodeById.get(id))
                .filter((n): n is NodeRecord => n !== undefined);

              const completedSections = (await sectionsRepo.listByProject(projectId)).filter(
                (s) => s.order < sectionIndex,
              );
              const earlierNodes: NodeRecord[] = [];
              for (let i = 0; i < sectionIndex; i++) {
                const prevSec = outlineSections[i]!;
                for (const nid of prevSec.nodeIds) {
                  const found = nodeById.get(nid);
                  if (found) earlierNodes.push(found);
                }
              }

              const coveredTerms =
                completedSections.length > 0
                  ? extractCoveredTermsFromSections(completedSections)
                  : extractCoveredTermsFromNodes(earlierNodes);

              await runReduceForSection({
                projectId,
                outlineSection: outlineSec,
                order: sectionIndex,
                sectionNodes,
                coveredTerms,
                courseName: project.courseName,
                presetId: project.presetId,
                density: project.density,
                outputLang: project.outputLang,
                customInstructions: project.customInstructions,
                model: reduceModel,
                provider: managedReduceProvider,
                signal,
              });

              await tasksRepo.setStatus(task.id, 'done', undefined, taskLabel);
              completedInThisRun += 1;
            } catch (err: unknown) {
              if (err instanceof ProviderError && err.kind === 'aborted') {
                await tasksRepo.setStatus(task.id, 'pending', undefined, taskLabel);
                throw err;
              }
              const message = redactApiKey(err instanceof Error ? err.message : String(err));
              const diag = buildTaskDiagnosticsFromError(err, reduceModel, 'schema');
              await tasksRepo.setStatus(task.id, 'error', message, taskLabel, diag);
            }
          });
        }),
      );
    } catch (err: unknown) {
      if (!(err instanceof ProviderError && err.kind === 'aborted')) {
        // Keep completed work intact in Dexie
      }
    } finally {
      this.activePool = null;
      this.updateState(
        {
          isRunning: false,
          currentPhase: null,
          rateLimitUntil: null,
        },
        options.onStateChange,
      );
    }
  }
}

export interface RegenerateSectionOptions {
  projectId: string;
  sectionId: string;
  provider: AIProvider;
  reduceModel?: string;
  retryOptions?: Omit<RetryOptions, 'signal' | 'onRetry'>;
  signal?: AbortSignal;
}

/**
 * Regenerates a single section in isolation (AGENTS.md section 6.3):
 * Touches ONLY that section's `sections` row and its `reduce` task.
 * Map nodes and all other sections remain untouched.
 */
export async function regenerateSection(options: RegenerateSectionOptions): Promise<void> {
  const { projectId, sectionId, provider } = options;
  const project = await projectsRepo.get(projectId);
  if (!project) {
    throw new Error(`Proyek tidak ditemukan: ${projectId}`);
  }

  const outline = await outlinesRepo.getForProject(projectId);
  if (!outline) {
    throw new Error('Outline proyek belum tersedia.');
  }

  const sectionIndex = outline.sections.findIndex((s) => s.id === sectionId);
  if (sectionIndex < 0) {
    throw new Error(`Seksi "${sectionId}" tidak ditemukan di dalam outline.`);
  }

  const outlineSection: OutlineSection = outline.sections[sectionIndex]!;
  const effective = await resolveEffectiveModels();
  const reduceModel = options.reduceModel ?? effective.reduceModel;

  const allNodes = await nodesRepo.listByProject(projectId);
  const nodeById = new Map<string, NodeRecord>(allNodes.map((n) => [n.id, n]));
  const sectionNodes = outlineSection.nodeIds
    .map((id) => nodeById.get(id))
    .filter((n): n is NodeRecord => n !== undefined);

  const otherSections = (await sectionsRepo.listByProject(projectId)).filter(
    (s) => s.id !== sectionId && s.order < sectionIndex,
  );
  const coveredTerms = extractCoveredTermsFromSections(otherSections);

  const taskLabel = `Reduce, ${outlineSection.title}`;
  const task = await getOrCreateTask(projectId, 'reduce', sectionId, taskLabel);
  await tasksRepo.setStatus(task.id, 'running', undefined, taskLabel);

  const pool = new TaskPool(1);
  const managedProvider = createManagedProvider({
    base: provider,
    projectId,
    phase: 'reduce',
    taskId: task.id,
    pool,
    retryOptions: options.retryOptions,
    onRateLimitWait: () => {},
    onAuthOrQuotaError: () => {},
  });

  try {
    await runReduceForSection({
      projectId,
      outlineSection,
      order: sectionIndex,
      sectionNodes,
      coveredTerms,
      courseName: project.courseName,
      presetId: project.presetId,
      density: project.density,
      outputLang: project.outputLang,
      customInstructions: project.customInstructions,
      model: reduceModel,
      provider: managedProvider,
      signal: options.signal,
    });
    await tasksRepo.setStatus(task.id, 'done', undefined, taskLabel);
  } catch (err: unknown) {
    const message = redactApiKey(err instanceof Error ? err.message : String(err));
    const diag = buildTaskDiagnosticsFromError(err, reduceModel, 'schema');
    await tasksRepo.setStatus(task.id, 'error', message, taskLabel, diag);
    throw err;
  }
}

/**
 * Resets a single failed task back to `pending` (`error -> pending` manual retry) and clears its attempt counter.
 */
export async function resetTaskToPending(taskId: string): Promise<void> {
  await tasksRepo.setStatus(taskId, 'pending');
}

/**
 * Resets all tasks in a phase back to `pending` with `attempts = 0` ("Ulangi fase ini").
 * Existing Map nodes in Dexie are preserved so cached chunks do not re-call the API.
 */
export async function resetPhaseToPending(
  projectId: string,
  phase: TaskPhase,
): Promise<number> {
  return tasksRepo.resetPhaseTasks(projectId, phase);
}

export const defaultOrchestrator = new PipelineOrchestrator();
