import type { GoogleGenAI } from '@google/genai';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { toGeminiJsonSchema } from '../ast/schema';
import {
  detectModelMode,
  pickDefaultModels,
  pickModelsForMode,
} from '../config/models';
import {
  GeminiProvider,
  mapToProviderError,
  TIER_UNAVAILABLE_MESSAGE,
} from './gemini';
import { ProviderError, redactApiKey } from './provider';

describe('GeminiProvider & error mapping', () => {
  const SimpleSchema = z.strictObject({
    answer: z.string().min(1),
  });
  const simpleJsonSchema = toGeminiJsonSchema(SimpleSchema);

  it('maps 429 rate-limit error with google.rpc.RetryInfo retryDelay to retryAfterMs', () => {
    const rawErr = Object.assign(
      new Error(
        '429 RESOURCE_EXHAUSTED: [{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"16s"}]',
      ),
      { status: 429 },
    );
    const mapped = mapToProviderError(rawErr);
    expect(mapped.kind).toBe('rate_limit');
    expect(mapped.status).toBe(429);
    expect(mapped.retryAfterMs).toBe(16_000);
  });

  it('maps 429 billing/daily quota exhaustion without retryDelay to quota', () => {
    const rawErr = Object.assign(
      new Error('You exceeded your current quota, please check your plan and billing details.'),
      { status: 429 },
    );
    const mapped = mapToProviderError(rawErr);
    expect(mapped.kind).toBe('quota');
  });

  it('maps 401/403 API key errors to auth', () => {
    const rawErr = Object.assign(new Error('API key not valid. Please pass a valid API key.'), {
      status: 400,
    });
    expect(mapToProviderError(rawErr).kind).toBe('auth');
    expect(mapToProviderError(Object.assign(new Error('Forbidden'), { status: 403 })).kind).toBe(
      'auth',
    );
  });

  it('maps 5xx to server and fetch failures to network', () => {
    expect(
      mapToProviderError(Object.assign(new Error('Internal error'), { status: 503 })).kind,
    ).toBe('server');
    expect(mapToProviderError(new TypeError('Failed to fetch')).kind).toBe('network');
  });

  it('falls back to JSON mode without responseJsonSchema when endpoint rejects schema with 400', async () => {
    const generateContent = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('400 Invalid argument: responseJsonSchema is not supported'), {
          status: 400,
        }),
      )
      .mockResolvedValueOnce({
        text: JSON.stringify({ answer: 'Berhasil lewat fallback JSON mode' }),
        usageMetadata: {
          promptTokenCount: 50,
          candidatesTokenCount: 12,
          cachedContentTokenCount: 10,
        },
        candidates: [{ finishReason: 'STOP' }],
      });

    const fakeClient = {
      models: { generateContent, countTokens: vi.fn(), list: vi.fn() },
      caches: { create: vi.fn(), delete: vi.fn() },
    } as unknown as GoogleGenAI;

    const provider = new GeminiProvider('fake-key', fakeClient);
    const result = await provider.generateStructured({
      model: 'gemini-2.5-flash',
      system: 'Jawab singkat',
      parts: [{ kind: 'text', text: 'Halo' }],
      schema: SimpleSchema,
      jsonSchema: simpleJsonSchema,
      maxOutputTokens: 200,
      temperature: 0.1,
    });

    expect(result.data).toEqual({ answer: 'Berhasil lewat fallback JSON mode' });
    expect(result.usage).toEqual({
      inputTokens: 50,
      outputTokens: 12,
      cachedTokens: 10,
      thoughtsTokens: 0,
    });
    expect(generateContent).toHaveBeenCalledTimes(2);
    // Second call omits responseJsonSchema
    const secondCallArg = generateContent.mock.calls[1]![0] as {
      config: Record<string, unknown>;
    };
    expect(secondCallArg.config['responseMimeType']).toBe('application/json');
    expect(secondCallArg.config['responseJsonSchema']).toBeUndefined();
  });

  it('maps finishReason MAX_TOKENS to truncated and SAFETY to blocked', async () => {
    const generateContent = vi
      .fn()
      .mockResolvedValueOnce({
        text: '{"answer": "terpot',
        candidates: [{ finishReason: 'MAX_TOKENS' }],
      })
      .mockResolvedValueOnce({
        text: '',
        candidates: [{ finishReason: 'SAFETY' }],
      });

    const fakeClient = {
      models: { generateContent, countTokens: vi.fn(), list: vi.fn() },
      caches: { create: vi.fn(), delete: vi.fn() },
    } as unknown as GoogleGenAI;

    const provider = new GeminiProvider('fake-key', fakeClient);

    await expect(
      provider.generateStructured({
        model: 'gemini-2.5-flash',
        system: 'Sys',
        parts: [{ kind: 'text', text: 'Input' }],
        schema: SimpleSchema,
        jsonSchema: simpleJsonSchema,
        maxOutputTokens: 100,
        temperature: 0.1,
      }),
    ).rejects.toMatchObject({ kind: 'truncated' });

    await expect(
      provider.generateText({
        model: 'gemini-2.5-flash',
        system: 'Sys',
        parts: [{ kind: 'text', text: 'Input' }],
        maxOutputTokens: 100,
        temperature: 0.1,
      }),
    ).rejects.toMatchObject({ kind: 'blocked' });
  });

  it('lists models filtering generateContent support and dynamically picks newest flash and pro defaults', async () => {
    const fakeClient = {
      models: {
        generateContent: vi.fn(),
        countTokens: vi.fn(),
        list: vi.fn().mockResolvedValue({
          models: [
            {
              name: 'models/text-embedding-004',
              displayName: 'Text Embedding 004',
              supportedActions: ['embedContent'],
            },
            {
              name: 'models/gemini-2.0-flash',
              displayName: 'Gemini 2.0 Flash',
              supportedActions: ['generateContent', 'countTokens'],
            },
            {
              name: 'models/gemini-3.0-flash',
              displayName: 'Gemini 3.0 Flash',
              supportedActions: ['generateContent', 'countTokens'],
            },
            {
              name: 'models/gemini-3.0-pro',
              displayName: 'Gemini 3.0 Pro',
              supportedActions: ['generateContent', 'countTokens'],
            },
          ],
        }),
      },
      caches: { create: vi.fn(), delete: vi.fn() },
    } as unknown as GoogleGenAI;

    const provider = new GeminiProvider('fake-key', fakeClient);
    const models = await provider.listModels();

    expect(models.map((m) => m.id)).toEqual([
      'gemini-2.0-flash',
      'gemini-3.0-flash',
      'gemini-3.0-pro',
    ]);

    const defaults = pickDefaultModels(models);
    expect(defaults).toEqual({
      mapModel: 'gemini-3.0-flash',
      reduceModel: 'gemini-3.0-pro',
      visionModel: 'gemini-3.0-flash',
    });
  });

  it('picks Free vs Quality mode models dynamically and detects custom mode on manual edit', () => {
    const models = [
      { id: 'gemini-2.5-flash-lite', displayName: 'Gemini 2.5 Flash-Lite' },
      { id: 'gemini-3.0-flash-lite', displayName: 'Gemini 3.0 Flash-Lite' },
      { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' },
      { id: 'gemini-3.0-flash', displayName: 'Gemini 3.0 Flash' },
      { id: 'gemini-3.0-pro', displayName: 'Gemini 3.0 Pro' },
    ];

    const freePicked = pickModelsForMode(models, 'free');
    expect(freePicked).toEqual({
      mapModel: 'gemini-3.0-flash-lite',
      visionModel: 'gemini-3.0-flash-lite',
      reduceModel: 'gemini-3.0-flash', // NEVER pro in free mode
    });

    const qualityPicked = pickModelsForMode(models, 'quality');
    expect(qualityPicked).toEqual({
      mapModel: 'gemini-3.0-flash',
      visionModel: 'gemini-3.0-flash',
      reduceModel: 'gemini-3.0-pro',
    });

    expect(detectModelMode(freePicked, models)).toBe('free');
    expect(detectModelMode(qualityPicked, models)).toBe('quality');
    expect(
      detectModelMode({ ...freePicked, reduceModel: 'gemini-2.5-flash' }, models),
    ).toBe('custom');
  });

  it('maps model unavailable in free tier (limit: 0 or free-tier message) to non-retryable quota error with clear Indonesian message', () => {
    const zeroLimitErr = Object.assign(
      new Error(
        '429 RESOURCE_EXHAUSTED: Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0',
      ),
      { status: 429 },
    );
    const mappedZero = mapToProviderError(zeroLimitErr);
    expect(mappedZero.kind).toBe('quota');
    expect(mappedZero.message).toBe(TIER_UNAVAILABLE_MESSAGE);

    const permDeniedTierErr = Object.assign(
      new Error('Model gemini-3.0-pro is not available on the free tier. Please enable billing.'),
      { status: 403 },
    );
    const mappedPerm = mapToProviderError(permDeniedTierErr);
    expect(mappedPerm.kind).toBe('quota');
    expect(mappedPerm.message).toBe(TIER_UNAVAILABLE_MESSAGE);
  });

  it('redacts API key from ProviderError messages and raw network/SDK errors', () => {
    const secretKey = 'AIzaSyD9876543210SecretKeyTestValue123';
    const rawErr = new Error(
      `Request failed: https://generativelanguage.googleapis.com/v1beta/models?key=${secretKey} with token ${secretKey}`,
    );
    const mapped = mapToProviderError(rawErr, undefined, secretKey);
    expect(mapped.message).not.toContain(secretKey);
    expect(mapped.message).toContain('[REDACTED_KEY]');
    expect(JSON.stringify(mapped.diagnostics)).not.toContain(secretKey);

    const directErr = new ProviderError('network', `Failed with key=${secretKey}`);
    expect(directErr.message).not.toContain(secretKey);
    expect(redactApiKey(`Bearer ${secretKey}`, secretKey)).toBe('Bearer [REDACTED_KEY]');
  });

  it('classifies HTTP 400 as invalid_request (not retried, not labeled Gangguan sementara) and stops after single schema->fallback attempt showing both messages', async () => {
    const secretKey = 'AIzaSySecretKeyIn400DiagnosticTest999';
    const raw400 = Object.assign(
      new Error(`400 INVALID_ARGUMENT: Invalid value at 'generation_config' with key=${secretKey}`),
      { status: 400 },
    );
    const mapped400 = mapToProviderError(raw400, undefined, secretKey, {
      model: 'gemini-3.5-flash-lite',
      modePath: 'schema',
      requestChars: 1234,
    });
    expect(mapped400.kind).toBe('invalid_request');
    expect(mapped400.status).toBe(400);
    expect(mapped400.message).not.toContain('Gangguan sementara');
    expect(mapped400.message).not.toContain(secretKey);
    expect(mapped400.diagnostics?.httpStatus).toBe(400);
    expect(mapped400.diagnostics?.googleStatus).toBe('INVALID_ARGUMENT');
    expect(mapped400.diagnostics?.apiMessage).not.toContain(secretKey);

    // When both schema and json_fallback return 400, generateContent is called ONCE per path (2 total) and throws invalid_request with both messages
    const generateContent = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(
          new Error('400 INVALID_ARGUMENT: responseJsonSchema keyword not supported'),
          { status: 400 },
        ),
      )
      .mockRejectedValueOnce(
        Object.assign(
          new Error(`400 INVALID_ARGUMENT: Request payload invalid for key=${secretKey}`),
          { status: 400 },
        ),
      );

    const fakeClient = {
      models: { generateContent, countTokens: vi.fn(), list: vi.fn() },
      caches: { create: vi.fn(), delete: vi.fn() },
    } as unknown as GoogleGenAI;

    const provider = new GeminiProvider(secretKey, fakeClient);
    let caught: ProviderError | undefined;
    try {
      await provider.generateStructured({
        model: 'gemini-3.5-flash-lite',
        system: 'Sys',
        parts: [{ kind: 'text', text: 'Uji 400 ganda' }],
        schema: SimpleSchema,
        jsonSchema: simpleJsonSchema,
        maxOutputTokens: 1500,
        temperature: 0.1,
      });
    } catch (err: unknown) {
      caught = err as ProviderError;
    }

    expect(generateContent).toHaveBeenCalledTimes(2);
    expect(caught).toBeInstanceOf(ProviderError);
    expect(caught?.kind).toBe('invalid_request');
    expect(caught?.message).toContain('Jalur skema (HTTP 400)');
    expect(caught?.message).toContain('Jalur fallback JSON (HTTP 400)');
    expect(caught?.message).not.toContain(secretKey);
    expect(caught?.diagnostics?.modePath).toBe('json_fallback');
    expect(caught?.diagnostics?.apiMessage).toContain('responseJsonSchema');
    expect(caught?.diagnostics?.fallbackApiMessage).toContain('Request payload invalid');
    expect(JSON.stringify(caught?.diagnostics)).not.toContain(secretKey);
  });

  it('forwards thinkingConfig to SDK and records thoughtsTokenCount in usage and MAX_TOKENS diagnostics', async () => {
    const generateContent = vi
      .fn()
      .mockResolvedValueOnce({
        text: '{"answer": "terpot',
        usageMetadata: {
          promptTokenCount: 310,
          candidatesTokenCount: 80,
          thoughtsTokenCount: 1420,
          cachedContentTokenCount: 0,
        },
        candidates: [{ finishReason: 'MAX_TOKENS' }],
      });

    const fakeClient = {
      models: { generateContent, countTokens: vi.fn(), list: vi.fn() },
      caches: { create: vi.fn(), delete: vi.fn() },
    } as unknown as GoogleGenAI;

    const provider = new GeminiProvider('fake-key', fakeClient);
    let caught: ProviderError | undefined;
    try {
      await provider.generateStructured({
        model: 'gemini-3.5-flash-lite',
        system: 'Sys',
        parts: [{ kind: 'text', text: 'Input kecil 300 token' }],
        schema: SimpleSchema,
        jsonSchema: simpleJsonSchema,
        maxOutputTokens: 3548,
        temperature: 0.1,
        thinkingConfig: { thinkingBudget: 0 },
      });
    } catch (err: unknown) {
      caught = err as ProviderError;
    }

    const firstCallConfig = (
      generateContent.mock.calls[0]![0] as { config: Record<string, unknown> }
    ).config;
    expect(firstCallConfig['thinkingConfig']).toEqual({ thinkingBudget: 0 });

    expect(caught?.kind).toBe('truncated');
    expect(caught?.diagnostics).toMatchObject({
      httpStatus: 200,
      finishReason: 'MAX_TOKENS',
      promptTokenCount: 310,
      candidatesTokenCount: 80,
      thoughtsTokenCount: 1420,
      model: 'gemini-3.5-flash-lite',
      modePath: 'schema',
    });
  });
});

