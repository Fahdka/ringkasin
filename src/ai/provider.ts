export type Part =
  | { kind: 'text'; text: string }
  | { kind: 'image'; mime: string; base64: string };

export interface ThinkingConfigInput {
  thinkingBudget?: number;
  thinkingLevel?: 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';
  includeThoughts?: boolean;
}

export type RequestModePath = 'schema' | 'json_fallback' | 'text';

export type LadderVariantId =
  | 'a_schema_thinking'
  | 'b_schema_no_thinking'
  | 'c_json_thinking'
  | 'd_json_no_thinking'
  | 'text_thinking'
  | 'text_no_thinking';

export interface AttemptedVariantDiagnostic {
  id: LadderVariantId;
  label: string;
  modePath: RequestModePath;
  hasSchema: boolean;
  thinkingConfig?: ThinkingConfigInput | null;
  httpStatus?: number;
  googleStatus?: string;
  apiMessage?: string;
  errorDetails?: string;
}

export interface SentParamsSummary {
  variantId?: LadderVariantId;
  variantLabel?: string;
  hasSchema: boolean;
  responseMimeType?: string;
  thinkingConfig?: ThinkingConfigInput | null;
  maxOutputTokens?: number;
  temperature?: number;
}

export interface ModelCapabilityProfile {
  supportsJsonSchema?: boolean;
  supportsThinkingBudgetZero?: boolean;
  supportsThinkingBudget?: boolean;
  supportsThinkingLevel?: boolean;
  bestConfig?: {
    structuredMode?: 'schema' | 'json_fallback';
    thinkingConfig?: ThinkingConfigInput | null;
  };
  checkedAt: number;
}

export interface TaskDiagnostics {
  httpStatus?: number;
  googleStatus?: string;
  apiMessage?: string;
  fallbackApiMessage?: string;
  errorDetails?: string;
  finishReason?: string;
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  cachedContentTokenCount?: number;
  model?: string;
  modePath?: RequestModePath;
  requestChars?: number;
  sentParams?: SentParamsSummary;
  attemptedVariants?: AttemptedVariantDiagnostic[];
  at?: number;
}

export interface GenerateRequest<T> {
  model: string;
  system: string;
  parts: Part[];                 // stable content first, volatile content last (caching)
  schema: import('zod').ZodType<T>;
  jsonSchema: object;            // derived from schema, Gemini-compatible
  maxOutputTokens: number;
  temperature: number;
  thinkingConfig?: ThinkingConfigInput;
  signal?: AbortSignal;
  cacheName?: string;            // explicit cache handle if available
}
export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  thoughtsTokens?: number;
}
export interface GenerateResult<T> { data: T; usage: Usage }
export interface TextRequest {
  model: string;
  system: string;
  parts: Part[];
  maxOutputTokens: number;
  temperature: number;
  thinkingConfig?: ThinkingConfigInput;
  signal?: AbortSignal;
}

export type ProviderErrorKind =
  | 'rate_limit' | 'quota' | 'auth' | 'network' | 'server'
  | 'blocked' | 'truncated' | 'invalid_output' | 'invalid_request' | 'aborted';

/**
 * Redacts Google API keys (`AIza...`), query/header key tokens (`key=...`, `api_key=...`),
 * and any known API key string so secrets never appear in logs, errors, or Dexie rows.
 */
export function redactApiKey(text: string, knownKey?: string): string {
  if (!text) return text;
  let redacted = text
    .replace(/AIza[0-9A-Za-z_-]{8,}/g, '[REDACTED_KEY]')
    .replace(/([?&]key=)[0-9A-Za-z_-]{8,}/gi, '$1[REDACTED_KEY]')
    .replace(/(api[_-]?key\s*[:=]\s*["']?)[0-9A-Za-z_-]{8,}/gi, '$1[REDACTED_KEY]');

  const trimmedKnown = knownKey?.trim();
  if (trimmedKnown && trimmedKnown.length >= 6) {
    const escaped = trimmedKnown.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    redacted = redacted.replace(new RegExp(escaped, 'g'), '[REDACTED_KEY]');
  }
  return redacted;
}

export function sanitizeDiagnostics(
  diag?: TaskDiagnostics,
  knownKey?: string,
): TaskDiagnostics | undefined {
  if (!diag) return undefined;
  return {
    ...diag,
    ...(diag.googleStatus !== undefined
      ? { googleStatus: redactApiKey(diag.googleStatus, knownKey) }
      : {}),
    ...(diag.apiMessage !== undefined
      ? { apiMessage: redactApiKey(diag.apiMessage, knownKey) }
      : {}),
    ...(diag.fallbackApiMessage !== undefined
      ? { fallbackApiMessage: redactApiKey(diag.fallbackApiMessage, knownKey) }
      : {}),
    ...(diag.errorDetails !== undefined
      ? { errorDetails: redactApiKey(diag.errorDetails, knownKey) }
      : {}),
    ...(diag.attemptedVariants !== undefined
      ? {
          attemptedVariants: diag.attemptedVariants.map((v) => ({
            ...v,
            label: redactApiKey(v.label, knownKey),
            ...(v.googleStatus !== undefined
              ? { googleStatus: redactApiKey(v.googleStatus, knownKey) }
              : {}),
            ...(v.apiMessage !== undefined
              ? { apiMessage: redactApiKey(v.apiMessage, knownKey) }
              : {}),
            ...(v.errorDetails !== undefined
              ? { errorDetails: redactApiKey(v.errorDetails, knownKey) }
              : {}),
          })),
        }
      : {}),
  };
}

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly status?: number;
  readonly retryAfterMs?: number;
  readonly diagnostics?: TaskDiagnostics;

  constructor(
    kind: ProviderErrorKind,
    message: string,
    status?: number,
    retryAfterMs?: number,
    diagnostics?: TaskDiagnostics,
  ) {
    super(redactApiKey(message));
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.diagnostics = sanitizeDiagnostics(diagnostics);
  }
}

export interface AIProvider {
  readonly id: string;
  generateStructured<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>>;
  generateText(req: TextRequest): Promise<{ text: string; usage: Usage }>;
  countTokens(model: string, parts: Part[]): Promise<number>;
  listModels(): Promise<{ id: string; displayName: string }[]>;
  createCache?(args: { model: string; system: string; parts: Part[]; ttlSeconds: number }): Promise<{ name: string; expiresAt: number }>;
  deleteCache?(name: string): Promise<void>;
}
