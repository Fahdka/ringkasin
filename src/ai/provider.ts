export type Part =
  | { kind: 'text'; text: string }
  | { kind: 'image'; mime: string; base64: string };

export interface GenerateRequest<T> {
  model: string;
  system: string;
  parts: Part[];                 // stable content first, volatile content last (caching)
  schema: import('zod').ZodType<T>;
  jsonSchema: object;            // derived from schema, Gemini-compatible
  maxOutputTokens: number;
  temperature: number;
  signal?: AbortSignal;
  cacheName?: string;            // explicit cache handle if available
}
export interface Usage { inputTokens: number; outputTokens: number; cachedTokens: number }
export interface GenerateResult<T> { data: T; usage: Usage }
export interface TextRequest { model: string; system: string; parts: Part[]; maxOutputTokens: number; temperature: number; signal?: AbortSignal }

export type ProviderErrorKind =
  | 'rate_limit' | 'quota' | 'auth' | 'network' | 'server'
  | 'blocked' | 'truncated' | 'invalid_output' | 'aborted';

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(
    kind: ProviderErrorKind,
    message: string,
    status?: number,
    retryAfterMs?: number,
  ) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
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
