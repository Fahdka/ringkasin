import {
  GoogleGenAI,
  type Part as SdkPart,
  type ThinkingConfig as SdkThinkingConfig,
  type ThinkingLevel as SdkThinkingLevel,
} from '@google/genai';
import type { z } from 'zod';
import { settingsRepo } from '../db/repos/settings';
import {
  ProviderError,
  redactApiKey,
  type AIProvider,
  type AttemptedVariantDiagnostic,
  type GenerateRequest,
  type GenerateResult,
  type LadderVariantId,
  type ModelCapabilityProfile,
  type Part,
  type RequestModePath,
  type SentParamsSummary,
  type TaskDiagnostics,
  type TextRequest,
  type ThinkingConfigInput,
  type Usage,
} from './provider';

const BLOCKED_FINISH_REASONS = new Set([
  'SAFETY',
  'RECITATION',
  'PROHIBITED_CONTENT',
  'BLOCKLIST',
  'SPII',
  'IMAGE_SAFETY',
]);

function toSdkParts(parts: Part[]): SdkPart[] {
  return parts.map((part) => {
    if (part.kind === 'text') {
      return { text: part.text };
    }
    return {
      inlineData: {
        mimeType: part.mime,
        data: part.base64,
      },
    };
  });
}

function toSdkThinkingConfig(cfg?: ThinkingConfigInput): SdkThinkingConfig | undefined {
  if (!cfg) return undefined;
  return {
    ...(cfg.thinkingBudget !== undefined ? { thinkingBudget: cfg.thinkingBudget } : {}),
    ...(cfg.thinkingLevel !== undefined
      ? { thinkingLevel: cfg.thinkingLevel as SdkThinkingLevel }
      : {}),
    ...(cfg.includeThoughts !== undefined ? { includeThoughts: cfg.includeThoughts } : {}),
  };
}

export function computeRequestChars(system: string, parts: readonly Part[]): number {
  let total = system.length;
  for (const part of parts) {
    total += part.kind === 'text' ? part.text.length : part.base64.length;
  }
  return total;
}

function extractUsage(usageMetadata: unknown): Usage {
  if (typeof usageMetadata !== 'object' || usageMetadata === null) {
    return { inputTokens: 0, outputTokens: 0, cachedTokens: 0, thoughtsTokens: 0 };
  }
  const meta = usageMetadata as {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    cachedContentTokenCount?: number;
    thoughtsTokenCount?: number;
  };
  return {
    inputTokens: meta.promptTokenCount ?? 0,
    outputTokens: meta.candidatesTokenCount ?? 0,
    cachedTokens: meta.cachedContentTokenCount ?? 0,
    thoughtsTokens: meta.thoughtsTokenCount ?? 0,
  };
}

/**
 * Extracts `retryAfterMs` from Gemini `google.rpc.RetryInfo` (`retryDelay: "16s"`)
 * or standard HTTP `Retry-After` headers/messages.
 */
export function parseRetryAfterMs(raw: unknown): number | undefined {
  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as Record<string, unknown>;
    if (typeof obj['retryAfterMs'] === 'number' && obj['retryAfterMs'] > 0) {
      return obj['retryAfterMs'];
    }
  }
  const text =
    typeof raw === 'string'
      ? raw
      : raw instanceof Error
        ? `${raw.message} ${JSON.stringify(raw)}`
        : JSON.stringify(raw ?? '');

  const retryDelayMatch = text.match(/"?retryDelay"?\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (retryDelayMatch?.[1]) {
    const seconds = parseFloat(retryDelayMatch[1]);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.ceil(seconds * 1000);
    }
  }

  const retryAfterMatch = text.match(/retry-after["\s:]+(\d+(?:\.\d+)?)/i);
  if (retryAfterMatch?.[1]) {
    const seconds = parseFloat(retryAfterMatch[1]);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.ceil(seconds * 1000);
    }
  }

  return undefined;
}

function extractStatus(err: unknown): number | undefined {
  if (typeof err === 'object' && err !== null) {
    const obj = err as Record<string, unknown>;
    if (typeof obj['status'] === 'number') return obj['status'];
    if (typeof obj['statusCode'] === 'number') return obj['statusCode'];
    if (typeof obj['code'] === 'number') return obj['code'];
  }
  if (err instanceof Error) {
    const match = err.message.match(/\b(400|401|403|404|429|500|502|503|504)\b/);
    if (match?.[1]) return parseInt(match[1], 10);
  }
  return undefined;
}

function extractGoogleStatus(err: unknown, message: string): string | undefined {
  if (typeof err === 'object' && err !== null) {
    const obj = err as Record<string, unknown>;
    if (typeof obj['statusText'] === 'string' && obj['statusText']) {
      return obj['statusText'];
    }
    if (
      typeof obj['error'] === 'object' &&
      obj['error'] !== null &&
      typeof (obj['error'] as Record<string, unknown>)['status'] === 'string'
    ) {
      return (obj['error'] as Record<string, unknown>)['status'] as string;
    }
  }
  const match = message.match(
    /\b(INVALID_ARGUMENT|FAILED_PRECONDITION|PERMISSION_DENIED|UNAUTHENTICATED|RESOURCE_EXHAUSTED|NOT_FOUND|ALREADY_EXISTS|ABORTED|OUT_OF_RANGE|UNIMPLEMENTED|INTERNAL|UNAVAILABLE|DEADLINE_EXCEEDED)\b/,
  );
  return match?.[1];
}

function findRawDetailsFromUnknown(err: unknown): unknown {
  if (typeof err === 'object' && err !== null) {
    const obj = err as Record<string, unknown>;
    if (obj['details'] !== undefined && obj['details'] !== null) {
      return obj['details'];
    }
    if (typeof obj['error'] === 'object' && obj['error'] !== null) {
      const inner = obj['error'] as Record<string, unknown>;
      if (inner['details'] !== undefined && inner['details'] !== null) {
        return inner['details'];
      }
    }
  }

  const rawMsg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (!rawMsg) return undefined;

  const firstBrace = rawMsg.indexOf('{');
  const lastBrace = rawMsg.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(rawMsg.slice(firstBrace, lastBrace + 1)) as Record<string, unknown>;
      if (parsed['details'] !== undefined) return parsed['details'];
      if (
        typeof parsed['error'] === 'object' &&
        parsed['error'] !== null &&
        (parsed['error'] as Record<string, unknown>)['details'] !== undefined
      ) {
        return (parsed['error'] as Record<string, unknown>)['details'];
      }
    } catch {
      // Not a standalone JSON object
    }
  }

  return undefined;
}

/**
 * Extracts and sanitizes `error.details` (such as `google.rpc.BadRequest` `fieldViolations`)
 * when Google includes structured error details in the HTTP response.
 */
export function extractErrorDetails(err: unknown, knownKey?: string): string | undefined {
  const rawDetails = findRawDetailsFromUnknown(err);
  if (rawDetails === undefined || rawDetails === null) return undefined;

  const items = Array.isArray(rawDetails) ? rawDetails : [rawDetails];
  if (items.length === 0) return undefined;

  const violations: string[] = [];
  for (const item of items) {
    if (typeof item === 'object' && item !== null) {
      const rec = item as Record<string, unknown>;
      if (Array.isArray(rec['fieldViolations'])) {
        for (const fv of rec['fieldViolations']) {
          if (typeof fv === 'object' && fv !== null) {
            const fvRec = fv as Record<string, unknown>;
            const field = typeof fvRec['field'] === 'string' ? fvRec['field'] : '<field>';
            const desc =
              typeof fvRec['description'] === 'string' ? fvRec['description'] : 'invalid';
            violations.push(`${field}: ${desc}`);
          }
        }
      }
    }
  }

  const jsonStr = JSON.stringify(rawDetails);
  const combined =
    violations.length > 0
      ? `fieldViolations: ${violations.join('; ')} | ${jsonStr}`
      : jsonStr;

  return redactApiKey(combined, knownKey);
}

export interface ErrorMappingContext {
  model?: string;
  modePath?: RequestModePath;
  requestChars?: number;
  sentParams?: SentParamsSummary;
  attemptedVariants?: AttemptedVariantDiagnostic[];
}

export const TIER_UNAVAILABLE_MESSAGE =
  'Model ini tidak tersedia di tier gratis. Ganti ke Mode Gratis atau aktifkan billing di AI Studio.';

export function isModelUnavailableInTierError(message: string, status?: number): boolean {
  if (
    /tidak tersedia di tier gratis|not available (?:in|on) (?:the )?free tier|free.?tier.*not (?:available|supported)|limit\s*:\s*0\b|"quota_limit_value"\s*:\s*"0"|free_tier_requests.*limit.*0/i.test(
      message,
    )
  ) {
    return true;
  }
  if (
    (status === 403 || status === 429) &&
    /free.?tier|billing.*required.*model|model.*requires.*billing/i.test(message)
  ) {
    return true;
  }
  return false;
}

export function mapToProviderError(
  err: unknown,
  signal?: AbortSignal,
  knownKey?: string,
  context?: ErrorMappingContext,
): ProviderError {
  if (err instanceof ProviderError) {
    const mergedDiag: TaskDiagnostics | undefined =
      err.diagnostics || context
        ? {
            ...(context?.model ? { model: context.model } : {}),
            ...(context?.modePath ? { modePath: context.modePath } : {}),
            ...(context?.requestChars !== undefined ? { requestChars: context.requestChars } : {}),
            ...(context?.sentParams ? { sentParams: context.sentParams } : {}),
            ...(context?.attemptedVariants ? { attemptedVariants: context.attemptedVariants } : {}),
            ...err.diagnostics,
          }
        : undefined;
    if ((knownKey && err.message.includes(knownKey)) || mergedDiag !== err.diagnostics) {
      return new ProviderError(
        err.kind,
        redactApiKey(err.message, knownKey),
        err.status,
        err.retryAfterMs,
        mergedDiag,
      );
    }
    return err;
  }

  if (signal?.aborted) {
    return new ProviderError('aborted', 'Permintaan dibatalkan oleh pengguna.');
  }

  const rawMessage = err instanceof Error ? err.message : String(err ?? 'Kesalahan tidak dikenal');
  const message = redactApiKey(rawMessage, knownKey);
  const name = err instanceof Error ? err.name : '';

  if (name === 'AbortError' || /\babort(ed)?\b/i.test(message)) {
    return new ProviderError('aborted', 'Permintaan dibatalkan.');
  }

  const status = extractStatus(err);
  const googleStatus = extractGoogleStatus(err, message);
  const retryAfterMs = parseRetryAfterMs(err);
  const errorDetails = extractErrorDetails(err, knownKey);

  const baseDiagnostics: TaskDiagnostics = {
    ...(status !== undefined ? { httpStatus: status } : {}),
    ...(googleStatus !== undefined ? { googleStatus } : {}),
    apiMessage: message,
    ...(errorDetails !== undefined ? { errorDetails } : {}),
    ...(context?.model ? { model: context.model } : {}),
    ...(context?.modePath ? { modePath: context.modePath } : {}),
    ...(context?.requestChars !== undefined ? { requestChars: context.requestChars } : {}),
    ...(context?.sentParams ? { sentParams: context.sentParams } : {}),
    ...(context?.attemptedVariants ? { attemptedVariants: context.attemptedVariants } : {}),
    at: Date.now(),
  };

  if (isModelUnavailableInTierError(message, status)) {
    return new ProviderError(
      'quota',
      TIER_UNAVAILABLE_MESSAGE,
      status ?? 429,
      undefined,
      baseDiagnostics,
    );
  }

  if (
    status === 401 ||
    status === 403 ||
    /API_KEY_INVALID|API key not valid|UNAUTHENTICATED|PERMISSION_DENIED|invalid api key/i.test(
      message,
    )
  ) {
    return new ProviderError(
      'auth',
      'API key tidak valid atau tidak memiliki izin akses. Periksa kembali API key di Pengaturan.',
      status ?? 401,
      undefined,
      baseDiagnostics,
    );
  }

  if (status === 429 || /RESOURCE_EXHAUSTED|rate.?limit|too many requests/i.test(message)) {
    const isHardQuota =
      /billing|exceeded your current quota|daily.?quota|quota_exceeded/i.test(message) &&
      retryAfterMs === undefined;
    if (isHardQuota) {
      return new ProviderError(
        'quota',
        'Kuota API habis. Periksa batas penggunaan atau tagihan akun Google AI Studio Anda.',
        429,
        undefined,
        baseDiagnostics,
      );
    }
    return new ProviderError(
      'rate_limit',
      'Batas permintaan tercapai.',
      429,
      retryAfterMs,
      baseDiagnostics,
    );
  }

  if (status !== undefined && status >= 500 && status < 600) {
    return new ProviderError(
      'server',
      `Layanan Gemini mengalami gangguan sementara (HTTP ${status}).`,
      status,
      retryAfterMs,
      baseDiagnostics,
    );
  }

  if (
    name === 'TypeError' ||
    /failed to fetch|networkerror|network request failed|econnreset|etimedout|enotfound|fetch failed/i.test(
      message,
    )
  ) {
    return new ProviderError(
      'network',
      'Koneksi jaringan terputus saat menghubungi Gemini API (Gangguan sementara).',
      status,
      undefined,
      baseDiagnostics,
    );
  }

  if (status === 400 || googleStatus === 'INVALID_ARGUMENT' || googleStatus === 'FAILED_PRECONDITION') {
    return new ProviderError(
      'invalid_request',
      message,
      status ?? 400,
      undefined,
      baseDiagnostics,
    );
  }

  return new ProviderError('server', message, status, retryAfterMs, baseDiagnostics);
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('```')) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
  }
  return trimmed;
}

export function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : '<root>';
      return `- ${path}: ${issue.message}`;
    })
    .join('\n');
}

function isHttp400InvalidRequestError(err: unknown): boolean {
  const status = extractStatus(err);
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/API_KEY_INVALID|API key not valid|UNAUTHENTICATED|PERMISSION_DENIED|invalid api key/i.test(msg)) {
    return false;
  }
  if (status === 400) return true;
  const googleStatus = extractGoogleStatus(err, msg);
  return googleStatus === 'INVALID_ARGUMENT' || googleStatus === 'FAILED_PRECONDITION';
}

interface LadderVariantSpec {
  id: LadderVariantId;
  label: string;
  modePath: RequestModePath;
  hasSchema: boolean;
  thinkingConfig: ThinkingConfigInput | null;
}

const runtimeCapabilitiesCache = new Map<string, ModelCapabilityProfile>();

export function clearRuntimeCapabilitiesCache(): void {
  runtimeCapabilitiesCache.clear();
}

export async function getModelCapabilityProfile(
  model: string,
): Promise<ModelCapabilityProfile | undefined> {
  const trimmed = model.trim();
  if (!trimmed) return undefined;
  let stored: ModelCapabilityProfile | undefined;
  try {
    stored = await settingsRepo.getModelCapability(trimmed);
  } catch {
    stored = undefined;
  }
  const mem = runtimeCapabilitiesCache.get(trimmed);
  if (stored && mem) {
    const newer = stored.checkedAt >= mem.checkedAt ? stored : mem;
    const older = stored.checkedAt >= mem.checkedAt ? mem : stored;
    const merged: ModelCapabilityProfile = {
      ...older,
      ...newer,
      bestConfig: {
        ...older.bestConfig,
        ...newer.bestConfig,
      },
    };
    runtimeCapabilitiesCache.set(trimmed, merged);
    return merged;
  }
  if (stored) {
    runtimeCapabilitiesCache.set(trimmed, stored);
    return stored;
  }
  return mem;
}

export async function saveModelCapabilityProfile(
  model: string,
  update: Partial<ModelCapabilityProfile>,
): Promise<ModelCapabilityProfile> {
  const trimmed = model.trim();
  const existing = (await getModelCapabilityProfile(trimmed)) ?? { checkedAt: Date.now() };
  const merged: ModelCapabilityProfile = {
    ...existing,
    ...update,
    bestConfig:
      update.bestConfig !== undefined
        ? { ...existing.bestConfig, ...update.bestConfig }
        : existing.bestConfig,
    checkedAt: update.checkedAt ?? Date.now(),
  };
  runtimeCapabilitiesCache.set(trimmed, merged);
  try {
    await settingsRepo.setModelCapability(trimmed, merged);
  } catch {
    // Ignore storage errors in non-IndexedDB unit test contexts
  }
  return merged;
}

export function isThinkingConfigRejectedByProfile(
  cfg: ThinkingConfigInput | null | undefined,
  profile?: ModelCapabilityProfile,
): boolean {
  if (!cfg || !profile) return false;
  if (cfg.thinkingBudget === 0 && profile.supportsThinkingBudgetZero === false) {
    return true;
  }
  if (
    cfg.thinkingBudget !== undefined &&
    cfg.thinkingBudget > 0 &&
    profile.supportsThinkingBudget === false
  ) {
    return true;
  }
  if (cfg.thinkingLevel !== undefined && profile.supportsThinkingLevel === false) {
    return true;
  }
  if (profile.bestConfig?.thinkingConfig === null) {
    if (
      cfg.thinkingBudget !== undefined &&
      cfg.thinkingBudget > 0 &&
      profile.supportsThinkingBudget === true
    ) {
      return false;
    }
    return true;
  }
  return false;
}

export function resolveCandidateThinkingConfig(
  requested: ThinkingConfigInput | undefined,
  profile?: ModelCapabilityProfile,
): ThinkingConfigInput {
  const base: ThinkingConfigInput = requested ?? { thinkingBudget: 0 };
  if (!profile) return base;

  // If the requested config is rejected by the profile, check if the profile found an alternative supported thinkingConfig
  if (isThinkingConfigRejectedByProfile(base, profile)) {
    const bestThinking = profile.bestConfig?.thinkingConfig;
    if (bestThinking && !isThinkingConfigRejectedByProfile(bestThinking, profile)) {
      return bestThinking;
    }
  }
  return base;
}

export function buildStructuredLadderVariants(
  requestedThinking: ThinkingConfigInput | undefined,
  profile?: ModelCapabilityProfile,
): LadderVariantSpec[] {
  const candidateThinking = resolveCandidateThinkingConfig(requestedThinking, profile);
  const allVariants: LadderVariantSpec[] = [
    {
      id: 'a_schema_thinking',
      label: '(a) skema + thinkingConfig',
      modePath: 'schema',
      hasSchema: true,
      thinkingConfig: candidateThinking,
    },
    {
      id: 'b_schema_no_thinking',
      label: '(b) skema tanpa thinkingConfig',
      modePath: 'schema',
      hasSchema: true,
      thinkingConfig: null,
    },
    {
      id: 'c_json_thinking',
      label: '(c) JSON mode + thinkingConfig',
      modePath: 'json_fallback',
      hasSchema: false,
      thinkingConfig: candidateThinking,
    },
    {
      id: 'd_json_no_thinking',
      label: '(d) JSON mode tanpa thinkingConfig',
      modePath: 'json_fallback',
      hasSchema: false,
      thinkingConfig: null,
    },
  ];

  if (!profile) {
    return allVariants;
  }

  const schemaRejected = profile.supportsJsonSchema === false;
  const thinkingRejected = isThinkingConfigRejectedByProfile(candidateThinking, profile);

  const allowed = allVariants.filter((v) => {
    if (v.hasSchema && schemaRejected) return false;
    if (v.thinkingConfig !== null && thinkingRejected) return false;
    return true;
  });

  const list = allowed.length > 0 ? allowed : [allVariants[3]!];

  // Prioritize the variant matching profile.bestConfig.structuredMode while preserving
  // canonical thinking-first order when candidateThinking is supported by the profile.
  const bestMode = profile.bestConfig?.structuredMode;

  if (bestMode !== undefined) {
    list.sort((x, y) => {
      const score = (v: LadderVariantSpec): number => (v.modePath === bestMode ? 1 : 0);
      return score(y) - score(x);
    });
  }

  return list;
}

export interface RawProbeRequest {
  model: string;
  parts: Part[];
  system?: string;
  temperature?: number;
  maxOutputTokens?: number;
  responseMimeType?: string;
  responseJsonSchema?: object;
  thinkingConfig?: ThinkingConfigInput | null;
  signal?: AbortSignal;
}

export interface RawProbeResponse {
  text: string;
  usage: Usage;
  diagnostics: TaskDiagnostics;
}

export class GeminiProvider implements AIProvider {
  readonly id = 'gemini';
  private readonly apiKey: string;
  private readonly client: GoogleGenAI;

  constructor(apiKey: string, client?: GoogleGenAI) {
    this.apiKey = apiKey;
    this.client = client ?? new GoogleGenAI({ apiKey });
  }

  private inspectResponseAndExtractText(
    response: unknown,
    context: {
      model: string;
      modePath: RequestModePath;
      requestChars: number;
      sentParams?: SentParamsSummary;
      attemptedVariants?: AttemptedVariantDiagnostic[];
    },
  ): { text: string; usage: Usage; diagnostics: TaskDiagnostics } {
    const res = (response ?? {}) as {
      text?: string;
      usageMetadata?: unknown;
      promptFeedback?: { blockReason?: string };
      candidates?: Array<{
        finishReason?: string;
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };

    const usage = extractUsage(res.usageMetadata);
    const candidate = res.candidates?.[0];
    const finishReason = candidate?.finishReason;

    const diagnostics: TaskDiagnostics = {
      httpStatus: 200,
      ...(finishReason ? { finishReason } : {}),
      promptTokenCount: usage.inputTokens,
      candidatesTokenCount: usage.outputTokens,
      ...(usage.thoughtsTokens !== undefined ? { thoughtsTokenCount: usage.thoughtsTokens } : {}),
      ...(usage.cachedTokens > 0 ? { cachedContentTokenCount: usage.cachedTokens } : {}),
      model: context.model,
      modePath: context.modePath,
      requestChars: context.requestChars,
      ...(context.sentParams ? { sentParams: context.sentParams } : {}),
      ...(context.attemptedVariants && context.attemptedVariants.length > 0
        ? { attemptedVariants: context.attemptedVariants }
        : {}),
      at: Date.now(),
    };

    if (res.promptFeedback?.blockReason) {
      throw new ProviderError(
        'blocked',
        `Permintaan diblokir oleh kebijakan keamanan (${res.promptFeedback.blockReason}).`,
        200,
        undefined,
        {
          ...diagnostics,
          finishReason: res.promptFeedback.blockReason,
        },
      );
    }

    if (finishReason === 'MAX_TOKENS') {
      const thoughtNote =
        usage.thoughtsTokens && usage.thoughtsTokens > 0
          ? ` (thoughtsTokenCount: ${usage.thoughtsTokens}, candidatesTokenCount: ${usage.outputTokens})`
          : '';
      throw new ProviderError(
        'truncated',
        `Keluaran model terpotong karena mencapai batas token maksimum (MAX_TOKENS)${thoughtNote}.`,
        200,
        undefined,
        diagnostics,
      );
    }

    if (finishReason && BLOCKED_FINISH_REASONS.has(finishReason)) {
      throw new ProviderError(
        'blocked',
        `Keluaran diblokir oleh filter keamanan (${finishReason}).`,
        200,
        undefined,
        diagnostics,
      );
    }

    const text =
      typeof res.text === 'string'
        ? res.text
        : (candidate?.content?.parts?.map((p) => p.text ?? '').join('') ?? '');

    if (!text.trim()) {
      throw new ProviderError(
        'invalid_output',
        'Model mengembalikan respons kosong.',
        200,
        undefined,
        diagnostics,
      );
    }

    return { text, usage, diagnostics };
  }

  /**
   * Executes a single probe request using the exact same `GoogleGenAI` client,
   * response inspection, and error mapping as production pipeline calls.
   */
  async executeRawProbe(req: RawProbeRequest): Promise<RawProbeResponse> {
    if (req.signal?.aborted) {
      throw new ProviderError('aborted', 'Permintaan dibatalkan.');
    }

    const sdkParts = toSdkParts(req.parts);
    const requestChars = computeRequestChars(req.system ?? '', req.parts);
    const sdkThinking = req.thinkingConfig ? toSdkThinkingConfig(req.thinkingConfig) : undefined;
    const modePath: RequestModePath = req.responseJsonSchema
      ? 'schema'
      : req.responseMimeType === 'application/json'
        ? 'json_fallback'
        : 'text';

    const hasAnyConfig =
      req.system !== undefined ||
      req.temperature !== undefined ||
      req.maxOutputTokens !== undefined ||
      req.responseMimeType !== undefined ||
      req.responseJsonSchema !== undefined ||
      sdkThinking !== undefined ||
      req.signal !== undefined;

    const sentParams: SentParamsSummary = {
      hasSchema: Boolean(req.responseJsonSchema),
      ...(req.responseMimeType ? { responseMimeType: req.responseMimeType } : {}),
      thinkingConfig: req.thinkingConfig ?? null,
      ...(req.maxOutputTokens !== undefined ? { maxOutputTokens: req.maxOutputTokens } : {}),
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
    };

    try {
      const rawResponse = await this.client.models.generateContent({
        model: req.model,
        contents: [{ role: 'user', parts: sdkParts }],
        ...(hasAnyConfig
          ? {
              config: {
                ...(req.system !== undefined ? { systemInstruction: req.system } : {}),
                ...(req.responseMimeType !== undefined
                  ? { responseMimeType: req.responseMimeType }
                  : {}),
                ...(req.responseJsonSchema !== undefined
                  ? { responseJsonSchema: req.responseJsonSchema }
                  : {}),
                ...(req.maxOutputTokens !== undefined
                  ? { maxOutputTokens: req.maxOutputTokens }
                  : {}),
                ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
                ...(sdkThinking ? { thinkingConfig: sdkThinking } : {}),
                ...(req.signal ? { abortSignal: req.signal } : {}),
              },
            }
          : {}),
      });

      return this.inspectResponseAndExtractText(rawResponse, {
        model: req.model,
        modePath,
        requestChars,
        sentParams,
      });
    } catch (err: unknown) {
      throw mapToProviderError(err, req.signal, this.apiKey, {
        model: req.model,
        modePath,
        requestChars,
        sentParams,
      });
    }
  }

  private async recordLadderSuccessInProfile(
    model: string,
    winner: LadderVariantSpec,
    attemptedFailures: readonly AttemptedVariantDiagnostic[],
    candidateThinking: ThinkingConfigInput,
  ): Promise<void> {
    const failedIds = new Set(attemptedFailures.map((f) => f.id));
    const update: Partial<ModelCapabilityProfile> = {
      supportsJsonSchema: winner.hasSchema,
      bestConfig: {
        structuredMode: winner.modePath === 'schema' ? 'schema' : 'json_fallback',
        thinkingConfig: winner.thinkingConfig,
      },
      checkedAt: Date.now(),
    };

    if (winner.thinkingConfig !== null) {
      if (candidateThinking.thinkingBudget === 0) {
        update.supportsThinkingBudgetZero = true;
        update.supportsThinkingBudget = true;
      } else if (
        candidateThinking.thinkingBudget !== undefined &&
        candidateThinking.thinkingBudget > 0
      ) {
        update.supportsThinkingBudget = true;
      }
      if (candidateThinking.thinkingLevel !== undefined) {
        update.supportsThinkingLevel = true;
      }
    } else if (failedIds.has('a_schema_thinking') || failedIds.has('c_json_thinking')) {
      if (candidateThinking.thinkingBudget === 0) {
        update.supportsThinkingBudgetZero = false;
      } else if (
        candidateThinking.thinkingBudget !== undefined &&
        candidateThinking.thinkingBudget > 0
      ) {
        update.supportsThinkingBudget = false;
      }
      if (candidateThinking.thinkingLevel !== undefined) {
        update.supportsThinkingLevel = false;
      }
    }

    await saveModelCapabilityProfile(model, update);
  }

  async generateStructured<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
    if (req.signal?.aborted) {
      throw new ProviderError('aborted', 'Permintaan dibatalkan.');
    }

    const sdkParts = toSdkParts(req.parts);
    const requestChars = computeRequestChars(req.system, req.parts);
    const profile = await getModelCapabilityProfile(req.model);
    const candidateThinking = resolveCandidateThinkingConfig(req.thinkingConfig, profile);
    const variants = buildStructuredLadderVariants(req.thinkingConfig, profile);

    const attemptedVariants: AttemptedVariantDiagnostic[] = [];
    let rawResponse: unknown;
    let winningVariant: LadderVariantSpec | undefined;
    let lastSentParams: SentParamsSummary | undefined;

    for (let i = 0; i < variants.length; i++) {
      const variant = variants[i]!;
      const sdkThinking = variant.thinkingConfig
        ? toSdkThinkingConfig(variant.thinkingConfig)
        : undefined;
      const callParts: SdkPart[] = variant.hasSchema
        ? sdkParts
        : [
            ...sdkParts,
            {
              text: `\nReturn valid JSON matching this JSON Schema:\n${JSON.stringify(req.jsonSchema)}`,
            },
          ];

      const sentParams: SentParamsSummary = {
        variantId: variant.id,
        variantLabel: variant.label,
        hasSchema: variant.hasSchema,
        responseMimeType: 'application/json',
        thinkingConfig: variant.thinkingConfig,
        maxOutputTokens: req.maxOutputTokens,
        temperature: req.temperature,
      };
      lastSentParams = sentParams;

      try {
        rawResponse = await this.client.models.generateContent({
          model: req.model,
          contents: [{ role: 'user', parts: callParts }],
          config: {
            ...(req.cacheName
              ? { cachedContent: req.cacheName }
              : { systemInstruction: req.system }),
            responseMimeType: 'application/json',
            ...(variant.hasSchema ? { responseJsonSchema: req.jsonSchema } : {}),
            maxOutputTokens: req.maxOutputTokens,
            temperature: req.temperature,
            ...(sdkThinking ? { thinkingConfig: sdkThinking } : {}),
            ...(req.signal ? { abortSignal: req.signal } : {}),
          },
        });
        winningVariant = variant;
        break;
      } catch (err: unknown) {
        const mapped = mapToProviderError(err, req.signal, this.apiKey, {
          model: req.model,
          modePath: variant.modePath,
          requestChars,
          sentParams,
        });

        attemptedVariants.push({
          id: variant.id,
          label: variant.label,
          modePath: variant.modePath,
          hasSchema: variant.hasSchema,
          thinkingConfig: variant.thinkingConfig,
          httpStatus: mapped.status,
          googleStatus: mapped.diagnostics?.googleStatus,
          apiMessage: mapped.message,
          ...(mapped.diagnostics?.errorDetails !== undefined
            ? { errorDetails: mapped.diagnostics.errorDetails }
            : {}),
        });

        // Only advance to the next ladder step when the error is HTTP 400 (invalid_request)
        if (!isHttp400InvalidRequestError(err) || mapped.kind !== 'invalid_request') {
          throw new ProviderError(
            mapped.kind,
            mapped.message,
            mapped.status,
            mapped.retryAfterMs,
            {
              ...mapped.diagnostics,
              sentParams,
              attemptedVariants: [...attemptedVariants],
            },
          );
        }

        const isLastStep = i === variants.length - 1;
        if (isLastStep) {
          const allMessages = attemptedVariants
            .map((v) => {
              const detailSuffix = v.errorDetails ? ` [details: ${v.errorDetails}]` : '';
              return `${v.label} (HTTP ${v.httpStatus ?? 400}): ${v.apiMessage ?? '-'}${detailSuffix}`;
            })
            .join(' | ');
          const combinedDetails = attemptedVariants
            .map((v) => v.errorDetails)
            .filter((d): d is string => Boolean(d))
            .join(' | ');

          throw new ProviderError(
            'invalid_request',
            allMessages,
            mapped.status ?? 400,
            undefined,
            {
              ...mapped.diagnostics,
              httpStatus: mapped.status ?? 400,
              apiMessage: attemptedVariants[0]?.apiMessage ?? mapped.message,
              ...(attemptedVariants.length > 1
                ? {
                    fallbackApiMessage:
                      attemptedVariants[attemptedVariants.length - 1]?.apiMessage,
                  }
                : {}),
              ...(combinedDetails ? { errorDetails: combinedDetails } : {}),
              modePath: variant.modePath,
              model: req.model,
              requestChars,
              sentParams,
              attemptedVariants: [...attemptedVariants],
            },
          );
        }
      }
    }

    if (!winningVariant) {
      throw new ProviderError('invalid_request', 'Semua varian tangga fallback gagal.');
    }

    // Persist the winning variant in the model capability profile whenever we had to climb the ladder
    // or when no bestConfig was recorded yet.
    if (attemptedVariants.length > 0 || !profile?.bestConfig) {
      await this.recordLadderSuccessInProfile(
        req.model,
        winningVariant,
        attemptedVariants,
        candidateThinking,
      );
    }

    const { text, usage, diagnostics } = this.inspectResponseAndExtractText(rawResponse, {
      model: req.model,
      modePath: winningVariant.modePath,
      requestChars,
      sentParams: lastSentParams,
      attemptedVariants,
    });
    const cleanedJson = stripJsonCodeFences(text);

    let parsed: unknown;
    try {
      parsed = JSON.parse(cleanedJson);
    } catch (parseErr: unknown) {
      const detail = parseErr instanceof Error ? parseErr.message : 'JSON tidak valid';
      const msg = `- <root>: Respons bukan JSON yang sah (${detail})`;
      throw new ProviderError('invalid_output', msg, 200, undefined, {
        ...diagnostics,
        apiMessage: msg,
      });
    }

    const validation = req.schema.safeParse(parsed);
    if (!validation.success) {
      const issuesMsg = formatZodIssues(validation.error);
      throw new ProviderError('invalid_output', issuesMsg, 200, undefined, {
        ...diagnostics,
        apiMessage: issuesMsg,
      });
    }

    return {
      data: validation.data,
      usage,
    };
  }

  async generateText(req: TextRequest): Promise<{ text: string; usage: Usage }> {
    if (req.signal?.aborted) {
      throw new ProviderError('aborted', 'Permintaan dibatalkan.');
    }

    const requestChars = computeRequestChars(req.system, req.parts);
    const profile = await getModelCapabilityProfile(req.model);
    const candidateThinking = req.thinkingConfig
      ? resolveCandidateThinkingConfig(req.thinkingConfig, profile)
      : undefined;
    const omitThinkingFromProfile = isThinkingConfigRejectedByProfile(candidateThinking, profile);
    const effectiveThinking = omitThinkingFromProfile ? undefined : candidateThinking;
    const sdkThinking = toSdkThinkingConfig(effectiveThinking);

    const primarySentParams: SentParamsSummary = {
      variantId: sdkThinking ? 'text_thinking' : 'text_no_thinking',
      variantLabel: sdkThinking ? 'teks + thinkingConfig' : 'teks tanpa thinkingConfig',
      hasSchema: false,
      thinkingConfig: effectiveThinking ?? null,
      maxOutputTokens: req.maxOutputTokens,
      temperature: req.temperature,
    };

    try {
      const rawResponse = await this.client.models.generateContent({
        model: req.model,
        contents: [{ role: 'user', parts: toSdkParts(req.parts) }],
        config: {
          systemInstruction: req.system,
          maxOutputTokens: req.maxOutputTokens,
          temperature: req.temperature,
          ...(sdkThinking ? { thinkingConfig: sdkThinking } : {}),
          ...(req.signal ? { abortSignal: req.signal } : {}),
        },
      });
      const { text, usage } = this.inspectResponseAndExtractText(rawResponse, {
        model: req.model,
        modePath: 'text',
        requestChars,
        sentParams: primarySentParams,
      });
      return { text, usage };
    } catch (err: unknown) {
      if (sdkThinking && isHttp400InvalidRequestError(err)) {
        const firstMapped = mapToProviderError(err, req.signal, this.apiKey, {
          model: req.model,
          modePath: 'text',
          requestChars,
          sentParams: primarySentParams,
        });
        const attemptedVariants: AttemptedVariantDiagnostic[] = [
          {
            id: 'text_thinking',
            label: 'teks + thinkingConfig',
            modePath: 'text',
            hasSchema: false,
            thinkingConfig: effectiveThinking ?? null,
            httpStatus: firstMapped.status,
            googleStatus: firstMapped.diagnostics?.googleStatus,
            apiMessage: firstMapped.message,
            ...(firstMapped.diagnostics?.errorDetails !== undefined
              ? { errorDetails: firstMapped.diagnostics.errorDetails }
              : {}),
          },
        ];
        const fallbackSentParams: SentParamsSummary = {
          variantId: 'text_no_thinking',
          variantLabel: 'teks tanpa thinkingConfig',
          hasSchema: false,
          thinkingConfig: null,
          maxOutputTokens: req.maxOutputTokens,
          temperature: req.temperature,
        };

        try {
          const fallbackResponse = await this.client.models.generateContent({
            model: req.model,
            contents: [{ role: 'user', parts: toSdkParts(req.parts) }],
            config: {
              systemInstruction: req.system,
              maxOutputTokens: req.maxOutputTokens,
              temperature: req.temperature,
              ...(req.signal ? { abortSignal: req.signal } : {}),
            },
          });

          // Remember in the model capability profile that this thinkingConfig was rejected
          await saveModelCapabilityProfile(req.model, {
            ...(effectiveThinking?.thinkingBudget === 0
              ? { supportsThinkingBudgetZero: false }
              : {}),
            ...(effectiveThinking?.thinkingBudget !== undefined &&
            effectiveThinking.thinkingBudget > 0
              ? { supportsThinkingBudget: false }
              : {}),
            ...(effectiveThinking?.thinkingLevel !== undefined
              ? { supportsThinkingLevel: false }
              : {}),
            bestConfig: {
              ...profile?.bestConfig,
              thinkingConfig: null,
            },
            checkedAt: Date.now(),
          });

          const { text, usage } = this.inspectResponseAndExtractText(fallbackResponse, {
            model: req.model,
            modePath: 'text',
            requestChars,
            sentParams: fallbackSentParams,
            attemptedVariants,
          });
          return { text, usage };
        } catch (fallbackErr: unknown) {
          const secondMapped = mapToProviderError(fallbackErr, req.signal, this.apiKey, {
            model: req.model,
            modePath: 'text',
            requestChars,
            sentParams: fallbackSentParams,
          });
          attemptedVariants.push({
            id: 'text_no_thinking',
            label: 'teks tanpa thinkingConfig',
            modePath: 'text',
            hasSchema: false,
            thinkingConfig: null,
            httpStatus: secondMapped.status,
            googleStatus: secondMapped.diagnostics?.googleStatus,
            apiMessage: secondMapped.message,
            ...(secondMapped.diagnostics?.errorDetails !== undefined
              ? { errorDetails: secondMapped.diagnostics.errorDetails }
              : {}),
          });
          throw new ProviderError(
            secondMapped.kind,
            `teks + thinkingConfig (HTTP ${firstMapped.status ?? 400}): ${firstMapped.message} | teks tanpa thinkingConfig (HTTP ${secondMapped.status ?? 400}): ${secondMapped.message}`,
            secondMapped.status ?? firstMapped.status ?? 400,
            secondMapped.retryAfterMs,
            {
              ...secondMapped.diagnostics,
              apiMessage: firstMapped.message,
              fallbackApiMessage: secondMapped.message,
              sentParams: fallbackSentParams,
              attemptedVariants,
            },
          );
        }
      }
      throw mapToProviderError(err, req.signal, this.apiKey, {
        model: req.model,
        modePath: 'text',
        requestChars,
        sentParams: primarySentParams,
      });
    }
  }

  async countTokens(model: string, parts: Part[]): Promise<number> {
    try {
      const response = await this.client.models.countTokens({
        model,
        contents: [{ role: 'user', parts: toSdkParts(parts) }],
      });
      return response.totalTokens ?? 0;
    } catch (err: unknown) {
      throw mapToProviderError(err, undefined, this.apiKey);
    }
  }

  async listModels(): Promise<{ id: string; displayName: string }[]> {
    try {
      const pagerOrList: unknown = await this.client.models.list();
      const rawModels: Array<{
        name?: string;
        displayName?: string;
        supportedActions?: string[];
        supportedGenerationMethods?: string[];
      }> = [];

      if (
        typeof pagerOrList === 'object' &&
        pagerOrList !== null &&
        Symbol.asyncIterator in pagerOrList
      ) {
        for await (const item of pagerOrList as AsyncIterable<{
          name?: string;
          displayName?: string;
          supportedActions?: string[];
          supportedGenerationMethods?: string[];
        }>) {
          rawModels.push(item);
        }
      } else if (Array.isArray(pagerOrList)) {
        rawModels.push(
          ...(pagerOrList as Array<{
            name?: string;
            displayName?: string;
            supportedActions?: string[];
            supportedGenerationMethods?: string[];
          }>),
        );
      } else if (
        typeof pagerOrList === 'object' &&
        pagerOrList !== null &&
        'models' in pagerOrList &&
        Array.isArray((pagerOrList as { models: unknown[] }).models)
      ) {
        rawModels.push(
          ...((pagerOrList as {
            models: Array<{
              name?: string;
              displayName?: string;
              supportedActions?: string[];
              supportedGenerationMethods?: string[];
            }>;
          }).models),
        );
      }

      const filtered: { id: string; displayName: string }[] = [];
      for (const m of rawModels) {
        const rawName = m.name ?? '';
        if (!rawName) continue;
        const id = rawName.replace(/^models\//, '');
        const actions = m.supportedActions ?? m.supportedGenerationMethods;
        const supportsGenerate = Array.isArray(actions)
          ? actions.includes('generateContent')
          : id.startsWith('gemini-') && !id.includes('embedding');

        if (!supportsGenerate) continue;
        filtered.push({
          id,
          displayName: m.displayName ? `${m.displayName} (${id})` : id,
        });
      }

      return filtered;
    } catch (err: unknown) {
      throw mapToProviderError(err, undefined, this.apiKey);
    }
  }

  async createCache(args: {
    model: string;
    system: string;
    parts: Part[];
    ttlSeconds: number;
  }): Promise<{ name: string; expiresAt: number }> {
    try {
      const created = await this.client.caches.create({
        model: args.model,
        config: {
          systemInstruction: args.system,
          contents: [{ role: 'user', parts: toSdkParts(args.parts) }],
          ttl: `${args.ttlSeconds}s`,
        },
      });
      const name = created.name;
      if (!name) {
        throw new ProviderError('server', 'Server tidak mengembalikan nama cache.');
      }
      const expiresAt = created.expireTime
        ? new Date(created.expireTime).getTime()
        : Date.now() + args.ttlSeconds * 1000;
      return { name, expiresAt };
    } catch (err: unknown) {
      throw mapToProviderError(err, undefined, this.apiKey);
    }
  }

  async deleteCache(name: string): Promise<void> {
    try {
      await this.client.caches.delete({ name });
    } catch (err: unknown) {
      throw mapToProviderError(err, undefined, this.apiKey);
    }
  }
}
