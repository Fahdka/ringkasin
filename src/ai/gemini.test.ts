import 'fake-indexeddb/auto';
import type { GoogleGenAI } from '@google/genai';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { toGeminiJsonSchema } from '../ast/schema';
import {
  detectModelMode,
  pickDefaultModels,
  pickModelsForMode,
} from '../config/models';
import { db } from '../db/db';
import { settingsRepo } from '../db/repos/settings';
import {
  clearRuntimeCapabilitiesCache,
  extractErrorDetails,
  GeminiProvider,
  getModelCapabilityProfile,
  mapToProviderError,
  saveModelCapabilityProfile,
  TIER_UNAVAILABLE_MESSAGE,
} from './gemini';
import { ProviderError, redactApiKey } from './provider';

describe('GeminiProvider & error mapping', () => {
  const SimpleSchema = z.strictObject({
    answer: z.string().min(1),
  });
  const simpleJsonSchema = toGeminiJsonSchema(SimpleSchema);

  beforeEach(async () => {
    clearRuntimeCapabilitiesCache();
    await db.settings.clear();
  });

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

  it('climbs the fallback ladder: 400 at (a) schema+thinking then succeeds at (b) schema without thinking, remembers profile, and calls (b) directly next time', async () => {
    const generateContent = vi
      .fn()
      // Call 1, Step (a): schema + thinkingConfig -> HTTP 400
      .mockRejectedValueOnce(
        Object.assign(
          new Error('400 INVALID_ARGUMENT: Request contains an invalid argument.'),
          { status: 400 },
        ),
      )
      // Call 1, Step (b): schema without thinkingConfig -> HTTP 200 OK
      .mockResolvedValueOnce({
        text: JSON.stringify({ answer: 'Berhasil di langkah (b) tanpa thinking' }),
        usageMetadata: {
          promptTokenCount: 50,
          candidatesTokenCount: 12,
          cachedContentTokenCount: 10,
        },
        candidates: [{ finishReason: 'STOP' }],
      })
      // Call 2: should start directly at (b) without trying (a)
      .mockResolvedValueOnce({
        text: JSON.stringify({ answer: 'Panggilan kedua langsung (b)' }),
        usageMetadata: {
          promptTokenCount: 40,
          candidatesTokenCount: 10,
          cachedContentTokenCount: 0,
        },
        candidates: [{ finishReason: 'STOP' }],
      });

    const fakeClient = {
      models: { generateContent, countTokens: vi.fn(), list: vi.fn() },
      caches: { create: vi.fn(), delete: vi.fn() },
    } as unknown as GoogleGenAI;

    const provider = new GeminiProvider('fake-key', fakeClient);
    const result1 = await provider.generateStructured({
      model: 'gemini-3.5-flash-lite',
      system: 'Jawab singkat',
      parts: [{ kind: 'text', text: 'Halo' }],
      schema: SimpleSchema,
      jsonSchema: simpleJsonSchema,
      maxOutputTokens: 200,
      temperature: 0.1,
      thinkingConfig: { thinkingBudget: 0 },
    });

    expect(result1.data).toEqual({ answer: 'Berhasil di langkah (b) tanpa thinking' });
    expect(generateContent).toHaveBeenCalledTimes(2);

    // Step (a) had responseJsonSchema AND thinkingConfig
    const callA = generateContent.mock.calls[0]![0] as { config: Record<string, unknown> };
    expect(callA.config['responseJsonSchema']).toBeDefined();
    expect(callA.config['thinkingConfig']).toEqual({ thinkingBudget: 0 });

    // Step (b) kept responseJsonSchema and omitted thinkingConfig
    const callB = generateContent.mock.calls[1]![0] as { config: Record<string, unknown> };
    expect(callB.config['responseJsonSchema']).toBeDefined();
    expect(callB.config['thinkingConfig']).toBeUndefined();

    // Capability profile persisted in Dexie settings
    const savedProfile = await settingsRepo.getModelCapability('gemini-3.5-flash-lite');
    expect(savedProfile?.supportsJsonSchema).toBe(true);
    expect(savedProfile?.supportsThinkingBudgetZero).toBe(false);
    expect(savedProfile?.bestConfig).toEqual({
      structuredMode: 'schema',
      thinkingConfig: null,
    });

    // Second call uses the remembered profile and goes straight to (b) in 1 request
    const result2 = await provider.generateStructured({
      model: 'gemini-3.5-flash-lite',
      system: 'Jawab singkat',
      parts: [{ kind: 'text', text: 'Halo lagi' }],
      schema: SimpleSchema,
      jsonSchema: simpleJsonSchema,
      maxOutputTokens: 200,
      temperature: 0.1,
      thinkingConfig: { thinkingBudget: 0 },
    });

    expect(result2.data).toEqual({ answer: 'Panggilan kedua langsung (b)' });
    expect(generateContent).toHaveBeenCalledTimes(3);
    const secondRunCall = generateContent.mock.calls[2]![0] as {
      config: Record<string, unknown>;
    };
    expect(secondRunCall.config['responseJsonSchema']).toBeDefined();
    expect(secondRunCall.config['thinkingConfig']).toBeUndefined();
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

  it('stops as invalid_request with all 4 messages when all 4 fallback ladder variants return HTTP 400, and extracts sanitized error.details', async () => {
    const secretKey = 'AIzaSySecretKeyIn400DiagnosticTest999';
    const raw400WithDetails = Object.assign(
      new Error(
        `400 INVALID_ARGUMENT: {"error":{"code":400,"message":"Invalid value at 'generation_config' with key=${secretKey}","status":"INVALID_ARGUMENT","details":[{"@type":"type.googleapis.com/google.rpc.BadRequest","fieldViolations":[{"field":"generation_config.thinking_config.thinking_budget","description":"thinking_budget 0 is not supported for key=${secretKey}"}]}]}}`,
      ),
      { status: 400 },
    );

    const extracted = extractErrorDetails(raw400WithDetails, secretKey);
    expect(extracted).toContain('fieldViolations');
    expect(extracted).toContain('generation_config.thinking_config.thinking_budget');
    expect(extracted).not.toContain(secretKey);

    const mapped400 = mapToProviderError(raw400WithDetails, undefined, secretKey, {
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
    expect(mapped400.diagnostics?.errorDetails).toContain('fieldViolations');
    expect(mapped400.diagnostics?.errorDetails).not.toContain(secretKey);

    // 4-step ladder when all 4 variants fail with HTTP 400: (a), (b), (c), (d)
    const generateContent = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('400 msg-A: schema+thinking rejected'), {
          status: 400,
          details: [
            {
              fieldViolations: [
                { field: 'thinking_config', description: `bad thinking for ${secretKey}` },
              ],
            },
          ],
        }),
      )
      .mockRejectedValueOnce(
        Object.assign(new Error('400 msg-B: schema without thinking rejected'), { status: 400 }),
      )
      .mockRejectedValueOnce(
        Object.assign(new Error('400 msg-C: json+thinking rejected'), { status: 400 }),
      )
      .mockRejectedValueOnce(
        Object.assign(new Error(`400 msg-D: json without thinking rejected key=${secretKey}`), {
          status: 400,
        }),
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
        parts: [{ kind: 'text', text: 'Uji 400 empat langkah' }],
        schema: SimpleSchema,
        jsonSchema: simpleJsonSchema,
        maxOutputTokens: 1500,
        temperature: 0.1,
        thinkingConfig: { thinkingBudget: 0 },
      });
    } catch (err: unknown) {
      caught = err as ProviderError;
    }

    expect(generateContent).toHaveBeenCalledTimes(4);
    expect(caught).toBeInstanceOf(ProviderError);
    expect(caught?.kind).toBe('invalid_request');
    expect(caught?.message).toContain('(a) skema + thinkingConfig (HTTP 400)');
    expect(caught?.message).toContain('msg-A');
    expect(caught?.message).toContain('(b) skema tanpa thinkingConfig (HTTP 400)');
    expect(caught?.message).toContain('msg-B');
    expect(caught?.message).toContain('(c) JSON mode + thinkingConfig (HTTP 400)');
    expect(caught?.message).toContain('msg-C');
    expect(caught?.message).toContain('(d) JSON mode tanpa thinkingConfig (HTTP 400)');
    expect(caught?.message).toContain('msg-D');
    expect(caught?.message).not.toContain(secretKey);

    expect(caught?.diagnostics?.attemptedVariants).toHaveLength(4);
    expect(caught?.diagnostics?.attemptedVariants?.map((v) => v.id)).toEqual([
      'a_schema_thinking',
      'b_schema_no_thinking',
      'c_json_thinking',
      'd_json_no_thinking',
    ]);
    expect(caught?.diagnostics?.errorDetails).toContain('fieldViolations');
    expect(JSON.stringify(caught?.diagnostics)).not.toContain(secretKey);
  });

  it('uses saved capability profile to skip proven-rejected parameters in generateStructured and generateText (Vision)', async () => {
    const modelId = 'gemini-3.5-flash-lite';
    await saveModelCapabilityProfile(modelId, {
      supportsJsonSchema: false,
      supportsThinkingBudgetZero: false,
      supportsThinkingBudget: true,
      supportsThinkingLevel: false,
      bestConfig: {
        structuredMode: 'json_fallback',
        thinkingConfig: null,
      },
      checkedAt: Date.now(),
    });

    const profile = await getModelCapabilityProfile(modelId);
    expect(profile?.supportsJsonSchema).toBe(false);
    expect(profile?.supportsThinkingBudgetZero).toBe(false);

    const generateContent = vi
      .fn()
      // 1st call: generateStructured with {thinkingBudget: 0} -> must go straight to (d) JSON mode without thinkingConfig
      .mockResolvedValueOnce({
        text: JSON.stringify({ answer: 'Langsung varian (d)' }),
        candidates: [{ finishReason: 'STOP' }],
      })
      // 2nd call: generateText (Vision) with {thinkingBudget: 0} -> must omit thinkingConfig
      .mockResolvedValueOnce({
        text: 'Hasil transkripsi vision tanpa thinkingConfig',
        candidates: [{ finishReason: 'STOP' }],
      })
      // 3rd call: generateStructured (Reduce) with {thinkingBudget: 1024} -> supportsThinkingBudget is true, so keeps {thinkingBudget: 1024} but omits responseJsonSchema
      .mockResolvedValueOnce({
        text: JSON.stringify({ answer: 'Reduce memakai thinkingBudget 1024 di JSON mode' }),
        candidates: [{ finishReason: 'STOP' }],
      });

    const fakeClient = {
      models: { generateContent, countTokens: vi.fn(), list: vi.fn() },
      caches: { create: vi.fn(), delete: vi.fn() },
    } as unknown as GoogleGenAI;

    const provider = new GeminiProvider('fake-key', fakeClient);

    // 1. Map / Outline call ({thinkingBudget: 0})
    const mapRes = await provider.generateStructured({
      model: modelId,
      system: 'Map sys',
      parts: [{ kind: 'text', text: 'Chunk' }],
      schema: SimpleSchema,
      jsonSchema: simpleJsonSchema,
      maxOutputTokens: 1500,
      temperature: 0.1,
      thinkingConfig: { thinkingBudget: 0 },
    });
    expect(mapRes.data.answer).toBe('Langsung varian (d)');
    const call1Cfg = (generateContent.mock.calls[0]![0] as { config: Record<string, unknown> })
      .config;
    expect(call1Cfg['responseJsonSchema']).toBeUndefined();
    expect(call1Cfg['thinkingConfig']).toBeUndefined();
    expect(call1Cfg['responseMimeType']).toBe('application/json');

    // 2. Vision call ({thinkingBudget: 0})
    const visionRes = await provider.generateText({
      model: modelId,
      system: 'Vision sys',
      parts: [{ kind: 'text', text: 'Page' }],
      maxOutputTokens: 1500,
      temperature: 0.1,
      thinkingConfig: { thinkingBudget: 0 },
    });
    expect(visionRes.text).toContain('Hasil transkripsi vision');
    const call2Cfg = (generateContent.mock.calls[1]![0] as { config: Record<string, unknown> })
      .config;
    expect(call2Cfg['thinkingConfig']).toBeUndefined();

    // 3. Reduce call ({thinkingBudget: 1024}) where supportsThinkingBudget=true
    const reduceRes = await provider.generateStructured({
      model: modelId,
      system: 'Reduce sys',
      parts: [{ kind: 'text', text: 'Section' }],
      schema: SimpleSchema,
      jsonSchema: simpleJsonSchema,
      maxOutputTokens: 3500,
      temperature: 0.2,
      thinkingConfig: { thinkingBudget: 1024 },
    });
    expect(reduceRes.data.answer).toContain('Reduce memakai thinkingBudget 1024');
    const call3Cfg = (generateContent.mock.calls[2]![0] as { config: Record<string, unknown> })
      .config;
    expect(call3Cfg['responseJsonSchema']).toBeUndefined();
    expect(call3Cfg['thinkingConfig']).toEqual({ thinkingBudget: 1024 });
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

