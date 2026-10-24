import { formatZodIssues } from './gemini';
import {
  ProviderError,
  type AIProvider,
  type GenerateRequest,
  type GenerateResult,
  type Part,
  type TextRequest,
  type ThinkingConfigInput,
  type Usage,
} from './provider';

export type ScriptedStep =
  | { kind: 'structured'; data: unknown; usage?: Partial<Usage>; delayMs?: number }
  | { kind: 'text'; text: string; usage?: Partial<Usage>; delayMs?: number }
  | { kind: 'error'; error: ProviderError | Error; delayMs?: number };

export interface RecordedCall {
  method:
    | 'generateStructured'
    | 'generateText'
    | 'countTokens'
    | 'listModels'
    | 'createCache'
    | 'deleteCache';
  model?: string;
  system?: string;
  parts?: Part[];
  maxOutputTokens?: number;
  thinkingConfig?: ThinkingConfigInput;
  cacheName?: string;
  at: number;
}

const DEFAULT_USAGE: Usage = {
  inputTokens: 120,
  outputTokens: 60,
  cachedTokens: 0,
};

function waitWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    if (signal?.aborted) {
      return Promise.reject(new ProviderError('aborted', 'Permintaan dibatalkan.'));
    }
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ProviderError('aborted', 'Permintaan dibatalkan.'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ProviderError('aborted', 'Permintaan dibatalkan.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class FakeProvider implements AIProvider {
  readonly id = 'fake';
  private readonly queue: ScriptedStep[] = [];
  private latencyMs = 0;
  private models: { id: string; displayName: string }[] = [
    { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' },
    { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro' },
  ];
  private structuredHandler?: <T>(
    req: GenerateRequest<T>,
    callIndex: number,
  ) => Promise<{ data: unknown; usage?: Partial<Usage> }> | { data: unknown; usage?: Partial<Usage> };
  private textHandler?: (
    req: TextRequest,
    callIndex: number,
  ) => Promise<{ text: string; usage?: Partial<Usage> }> | { text: string; usage?: Partial<Usage> };
  private cacheHandler?: (args: {
    model: string;
    system: string;
    parts: Part[];
    ttlSeconds: number;
  }) => Promise<{ name: string; expiresAt: number }> | { name: string; expiresAt: number };

  readonly calls: RecordedCall[] = [];
  private cacheCounter = 0;
  readonly activeCaches = new Map<string, { model: string; expiresAt: number }>();

  setLatencyMs(ms: number): void {
    this.latencyMs = ms;
  }

  setModels(models: { id: string; displayName: string }[]): void {
    this.models = [...models];
  }

  enqueueStructured(data: unknown, usage?: Partial<Usage>, delayMs?: number): void {
    this.queue.push({ kind: 'structured', data, usage, delayMs });
  }

  enqueueText(text: string, usage?: Partial<Usage>, delayMs?: number): void {
    this.queue.push({ kind: 'text', text, usage, delayMs });
  }

  enqueueError(error: ProviderError | Error, delayMs?: number): void {
    this.queue.push({ kind: 'error', error, delayMs });
  }

  setStructuredHandler(
    handler:
      | (<T>(
          req: GenerateRequest<T>,
          callIndex: number,
        ) =>
          | Promise<{ data: unknown; usage?: Partial<Usage> }>
          | { data: unknown; usage?: Partial<Usage> })
      | undefined,
  ): void {
    this.structuredHandler = handler;
  }

  setTextHandler(
    handler:
      | ((
          req: TextRequest,
          callIndex: number,
        ) => Promise<{ text: string; usage?: Partial<Usage> }> | { text: string; usage?: Partial<Usage> })
      | undefined,
  ): void {
    this.textHandler = handler;
  }

  setCacheHandler(
    handler:
      | ((args: {
          model: string;
          system: string;
          parts: Part[];
          ttlSeconds: number;
        }) => Promise<{ name: string; expiresAt: number }> | { name: string; expiresAt: number })
      | undefined,
  ): void {
    this.cacheHandler = handler;
  }

  callCount(method?: RecordedCall['method']): number {
    if (!method) return this.calls.length;
    return this.calls.filter((c) => c.method === method).length;
  }

  reset(): void {
    this.queue.length = 0;
    this.calls.length = 0;
    this.activeCaches.clear();
    this.structuredHandler = undefined;
    this.textHandler = undefined;
    this.cacheHandler = undefined;
  }

  async generateStructured<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
    this.calls.push({
      method: 'generateStructured',
      model: req.model,
      system: req.system,
      parts: req.parts,
      maxOutputTokens: req.maxOutputTokens,
      thinkingConfig: req.thinkingConfig,
      cacheName: req.cacheName,
      at: Date.now(),
    });

    const step = this.queue.shift();
    const delay = step?.delayMs ?? this.latencyMs;
    await waitWithSignal(delay, req.signal);

    if (step) {
      if (step.kind === 'error') {
        throw step.error;
      }
      if (step.kind === 'text') {
        let parsed: unknown;
        try {
          parsed = JSON.parse(step.text);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : 'Invalid JSON';
          throw new ProviderError('invalid_output', `- <root>: ${msg}`);
        }
        const check = req.schema.safeParse(parsed);
        if (!check.success) {
          throw new ProviderError('invalid_output', formatZodIssues(check.error));
        }
        return {
          data: check.data,
          usage: { ...DEFAULT_USAGE, ...step.usage },
        };
      }
      const check = req.schema.safeParse(step.data);
      if (!check.success) {
        throw new ProviderError('invalid_output', formatZodIssues(check.error));
      }
      return {
        data: check.data,
        usage: { ...DEFAULT_USAGE, ...step.usage },
      };
    }

    if (this.structuredHandler) {
      const idx = this.callCount('generateStructured') - 1;
      const result = await this.structuredHandler(req, idx);
      if (req.signal?.aborted) {
        throw new ProviderError('aborted', 'Permintaan dibatalkan.');
      }
      const check = req.schema.safeParse(result.data);
      if (!check.success) {
        throw new ProviderError('invalid_output', formatZodIssues(check.error));
      }
      return {
        data: check.data,
        usage: { ...DEFAULT_USAGE, ...result.usage },
      };
    }

    throw new ProviderError(
      'server',
      'FakeProvider: antrean respons kosong dan tidak ada handler terstruktur.',
    );
  }

  async generateText(req: TextRequest): Promise<{ text: string; usage: Usage }> {
    this.calls.push({
      method: 'generateText',
      model: req.model,
      system: req.system,
      parts: req.parts,
      maxOutputTokens: req.maxOutputTokens,
      thinkingConfig: req.thinkingConfig,
      at: Date.now(),
    });

    const step = this.queue.shift();
    const delay = step?.delayMs ?? this.latencyMs;
    await waitWithSignal(delay, req.signal);

    if (step) {
      if (step.kind === 'error') {
        throw step.error;
      }
      if (step.kind === 'text') {
        return {
          text: step.text,
          usage: { ...DEFAULT_USAGE, ...step.usage },
        };
      }
      return {
        text: JSON.stringify(step.data),
        usage: { ...DEFAULT_USAGE, ...step.usage },
      };
    }

    if (this.textHandler) {
      const idx = this.callCount('generateText') - 1;
      const res = await this.textHandler(req, idx);
      return {
        text: res.text,
        usage: { ...DEFAULT_USAGE, ...res.usage },
      };
    }

    throw new ProviderError(
      'server',
      'FakeProvider: antrean teks kosong dan tidak ada textHandler.',
    );
  }

  async countTokens(model: string, parts: Part[]): Promise<number> {
    this.calls.push({
      method: 'countTokens',
      model,
      parts,
      at: Date.now(),
    });

    const step = this.queue.shift();
    if (step?.kind === 'error') {
      throw step.error;
    }

    let total = 0;
    for (const part of parts) {
      if (part.kind === 'text') {
        total += Math.max(1, Math.ceil(part.text.length / 4));
      } else {
        total += 258;
      }
    }
    return total;
  }

  async listModels(): Promise<{ id: string; displayName: string }[]> {
    this.calls.push({
      method: 'listModels',
      at: Date.now(),
    });

    const step = this.queue.shift();
    if (step?.kind === 'error') {
      throw step.error;
    }

    return [...this.models];
  }

  async createCache(args: {
    model: string;
    system: string;
    parts: Part[];
    ttlSeconds: number;
  }): Promise<{ name: string; expiresAt: number }> {
    this.calls.push({
      method: 'createCache',
      model: args.model,
      system: args.system,
      parts: args.parts,
      at: Date.now(),
    });

    const step = this.queue.shift();
    if (step?.kind === 'error') {
      throw step.error;
    }

    if (this.cacheHandler) {
      return this.cacheHandler(args);
    }

    this.cacheCounter += 1;
    const name = `cachedContents/fake-cache-${this.cacheCounter}`;
    const expiresAt = Date.now() + args.ttlSeconds * 1000;
    this.activeCaches.set(name, { model: args.model, expiresAt });
    return { name, expiresAt };
  }

  async deleteCache(name: string): Promise<void> {
    this.calls.push({
      method: 'deleteCache',
      cacheName: name,
      at: Date.now(),
    });
    this.activeCaches.delete(name);
  }
}

