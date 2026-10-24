import type { GoogleGenAI } from '@google/genai';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { toGeminiJsonSchema } from '../ast/schema';
import { pickDefaultModels } from '../config/models';
import { GeminiProvider, mapToProviderError } from './gemini';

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
});

