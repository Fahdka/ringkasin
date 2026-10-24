import {
  GoogleGenAI,
  type Part as SdkPart,
  type ThinkingConfig as SdkThinkingConfig,
  type ThinkingLevel as SdkThinkingLevel,
} from '@google/genai';
import type { z } from 'zod';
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

export interface ErrorMappingContext {
  model?: string;
  modePath?: RequestModePath;
  requestChars?: number;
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

  const baseDiagnostics: TaskDiagnostics = {
    ...(status !== undefined ? { httpStatus: status } : {}),
    ...(googleStatus !== undefined ? { googleStatus } : {}),
    apiMessage: message,
    ...(context?.model ? { model: context.model } : {}),
    ...(context?.modePath ? { modePath: context.modePath } : {}),
    ...(context?.requestChars !== undefined ? { requestChars: context.requestChars } : {}),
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

function isSchemaRejectionError(err: unknown): boolean {
  const status = extractStatus(err);
  if (status !== 400) return false;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/API_KEY_INVALID|API key not valid|UNAUTHENTICATED|PERMISSION_DENIED/i.test(msg)) {
    return false;
  }
  return /schema|response_json_schema|responseJsonSchema|response_schema|responseSchema|invalid argument|INVALID_ARGUMENT|unsupported/i.test(
    msg,
  );
}

function isThinkingConfigRejectionError(err: unknown): boolean {
  const status = extractStatus(err);
  if (status !== 400) return false;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /thinking|thinking_config|thinkingConfig|thinking_budget|thinkingBudget|thinking_level|thinkingLevel/i.test(
    msg,
  );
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

  async generateStructured<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
    if (req.signal?.aborted) {
      throw new ProviderError('aborted', 'Permintaan dibatalkan.');
    }

    const sdkParts = toSdkParts(req.parts);
    const requestChars = computeRequestChars(req.system, req.parts);
    const sdkThinking = toSdkThinkingConfig(req.thinkingConfig);
    let rawResponse: unknown;
    let modePath: RequestModePath = 'schema';

    try {
      rawResponse = await this.client.models.generateContent({
        model: req.model,
        contents: [{ role: 'user', parts: sdkParts }],
        config: {
          ...(req.cacheName ? { cachedContent: req.cacheName } : { systemInstruction: req.system }),
          responseMimeType: 'application/json',
          responseJsonSchema: req.jsonSchema,
          maxOutputTokens: req.maxOutputTokens,
          temperature: req.temperature,
          ...(sdkThinking ? { thinkingConfig: sdkThinking } : {}),
          ...(req.signal ? { abortSignal: req.signal } : {}),
        },
      });
    } catch (err: unknown) {
      // Fallback path (AGENTS.md section 7): if endpoint rejects responseJsonSchema (or thinkingConfig) at runtime
      // with HTTP 400, fall back ONCE to JSON mode without responseJsonSchema and describe schema in prompt.
      if (isSchemaRejectionError(err) || isThinkingConfigRejectionError(err)) {
        modePath = 'json_fallback';
        const omitThinkingInFallback = isThinkingConfigRejectionError(err);
        const schemaMapped = mapToProviderError(err, req.signal, this.apiKey, {
          model: req.model,
          modePath: 'schema',
          requestChars,
        });
        try {
          const fallbackParts: SdkPart[] = [
            ...sdkParts,
            {
              text: `\nReturn valid JSON matching this JSON Schema:\n${JSON.stringify(req.jsonSchema)}`,
            },
          ];
          rawResponse = await this.client.models.generateContent({
            model: req.model,
            contents: [{ role: 'user', parts: fallbackParts }],
            config: {
              ...(req.cacheName
                ? { cachedContent: req.cacheName }
                : { systemInstruction: req.system }),
              responseMimeType: 'application/json',
              maxOutputTokens: req.maxOutputTokens,
              temperature: req.temperature,
              ...(!omitThinkingInFallback && sdkThinking ? { thinkingConfig: sdkThinking } : {}),
              ...(req.signal ? { abortSignal: req.signal } : {}),
            },
          });
        } catch (fallbackErr: unknown) {
          const fallbackMapped = mapToProviderError(fallbackErr, req.signal, this.apiKey, {
            model: req.model,
            modePath: 'json_fallback',
            requestChars,
          });
          const combinedMessage = `Jalur skema (HTTP ${schemaMapped.status ?? 400}): ${schemaMapped.message} | Jalur fallback JSON (HTTP ${fallbackMapped.status ?? 400}): ${fallbackMapped.message}`;
          throw new ProviderError(
            fallbackMapped.kind,
            combinedMessage,
            fallbackMapped.status ?? schemaMapped.status ?? 400,
            fallbackMapped.retryAfterMs,
            {
              ...fallbackMapped.diagnostics,
              apiMessage: schemaMapped.message,
              fallbackApiMessage: fallbackMapped.message,
              modePath: 'json_fallback',
              model: req.model,
              requestChars,
            },
          );
        }
      } else {
        throw mapToProviderError(err, req.signal, this.apiKey, {
          model: req.model,
          modePath: 'schema',
          requestChars,
        });
      }
    }

    const { text, usage, diagnostics } = this.inspectResponseAndExtractText(rawResponse, {
      model: req.model,
      modePath,
      requestChars,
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
    const sdkThinking = toSdkThinkingConfig(req.thinkingConfig);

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
      });
      return { text, usage };
    } catch (err: unknown) {
      if (sdkThinking && isThinkingConfigRejectionError(err)) {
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
          const { text, usage } = this.inspectResponseAndExtractText(fallbackResponse, {
            model: req.model,
            modePath: 'text',
            requestChars,
          });
          return { text, usage };
        } catch (fallbackErr: unknown) {
          throw mapToProviderError(fallbackErr, req.signal, this.apiKey, {
            model: req.model,
            modePath: 'text',
            requestChars,
          });
        }
      }
      throw mapToProviderError(err, req.signal, this.apiKey, {
        model: req.model,
        modePath: 'text',
        requestChars,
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
