import 'fake-indexeddb/auto';
import type { GoogleGenAI } from '@google/genai';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/db';
import { settingsRepo } from '../db/repos/settings';
import {
  DIAGNOSIS_DELAY_MS,
  formatDiagnosisReportText,
  runModelDiagnosis,
  type ProbeId,
} from './diagnose';
import { clearRuntimeCapabilitiesCache, GeminiProvider } from './gemini';

describe('runModelDiagnosis & capability profile derivation', () => {
  beforeEach(async () => {
    clearRuntimeCapabilitiesCache();
    await db.settings.clear();
  });

  it('executes probes P1..P8 sequentially with 1500ms delay, saves capability profile to Dexie, and redacts API key from report', async () => {
    const secretKey = 'AIzaSySecretKeyInDiagnoseTest12345678';
    const validMapOutputJson = JSON.stringify({
      nodes: [
        {
          topic: 'Basis Data Relasional',
          summary: 'Menyimpan data dalam tabel baris dan kolom.',
          keyPoints: ['Kunci primer mengidentifikasi baris secara unik.'],
          definitions: [{ term: 'Primary Key', definition: 'Pengenal unik baris.' }],
          formulas: [],
          examples: [],
          comparisons: [],
          emphasis: true,
          pages: { from: 1, to: 1 },
        },
      ],
    });

    const seenConfigs: Array<Record<string, unknown> | undefined> = [];

    const generateContent = vi.fn().mockImplementation(async (arg: { config?: Record<string, unknown> }) => {
      seenConfigs.push(arg.config);
      const cfg = arg.config;

      // Simulate gemini-3.5-flash-lite rejecting any thinkingConfig (P7b, P7c, P7d, P7e) with 400 + error.details
      if (cfg && cfg['thinkingConfig'] !== undefined) {
        throw Object.assign(
          new Error(
            `400 INVALID_ARGUMENT: {"error":{"code":400,"message":"Request contains an invalid argument for key=${secretKey}","status":"INVALID_ARGUMENT","details":[{"@type":"type.googleapis.com/google.rpc.BadRequest","fieldViolations":[{"field":"thinking_config","description":"Thinking config not supported for key=${secretKey}"}]}]}}`,
          ),
          { status: 400 },
        );
      }

      // If schema is MapOutput (P6 or P8), return valid MapOutput JSON
      if (cfg && cfg['responseMimeType'] === 'application/json') {
        const schema = cfg['responseJsonSchema'] as { properties?: Record<string, unknown> } | undefined;
        if (schema?.properties && 'nodes' in schema.properties) {
          return {
            text: validMapOutputJson,
            usageMetadata: {
              promptTokenCount: 140,
              candidatesTokenCount: 65,
              thoughtsTokenCount: 0,
            },
            candidates: [{ finishReason: 'STOP' }],
          };
        }
        return {
          text: JSON.stringify({ a: 'ok' }),
          usageMetadata: {
            promptTokenCount: 25,
            candidatesTokenCount: 6,
            thoughtsTokenCount: 0,
          },
          candidates: [{ finishReason: 'STOP' }],
        };
      }

      return {
        text: 'OK',
        usageMetadata: {
          promptTokenCount: 15,
          candidatesTokenCount: 2,
          thoughtsTokenCount: 0,
        },
        candidates: [{ finishReason: 'STOP' }],
      };
    });

    const fakeClient = {
      models: { generateContent, countTokens: vi.fn(), list: vi.fn() },
      caches: { create: vi.fn(), delete: vi.fn() },
    } as unknown as GoogleGenAI;

    const provider = new GeminiProvider(secretKey, fakeClient);
    const sleepSpy = vi.fn().mockResolvedValue(undefined);

    const report = await runModelDiagnosis({
      model: 'gemini-3.5-flash-lite',
      apiKey: secretKey,
      provider,
      sleep: sleepSpy,
    });

    const expectedOrder: ProbeId[] = [
      'P1',
      'P2',
      'P3',
      'P4',
      'P5',
      'P6',
      'P7a',
      'P7b',
      'P7c',
      'P7d',
      'P7e',
      'P8',
    ];
    expect(report.probes.map((p) => p.id)).toEqual(expectedOrder);

    // 11 sleeps of 1,500 ms between the 12 sequential probes
    expect(sleepSpy).toHaveBeenCalledTimes(11);
    for (const call of sleepSpy.mock.calls) {
      expect(call[0]).toBe(DIAGNOSIS_DELAY_MS);
    }

    // Verify P1 has no config, P2 adds systemInstruction, P3 adds temperature+maxOutputTokens, P4 adds responseMimeType, P5 adds small schema, P6 adds MapOutput schema
    expect(seenConfigs[0]).toBeUndefined();
    expect(seenConfigs[1]?.['systemInstruction']).toBeDefined();
    expect(seenConfigs[1]?.['temperature']).toBeUndefined();
    expect(seenConfigs[2]?.['temperature']).toBe(0.1);
    expect(seenConfigs[2]?.['maxOutputTokens']).toBeGreaterThan(1500);
    expect(seenConfigs[3]?.['responseMimeType']).toBe('application/json');
    expect(seenConfigs[3]?.['responseJsonSchema']).toBeUndefined();
    expect(seenConfigs[4]?.['responseJsonSchema']).toEqual({
      type: 'object',
      properties: { a: { type: 'string' } },
      required: ['a'],
    });
    expect(seenConfigs[5]?.['responseJsonSchema']).toBeDefined();

    // P7b..P7e failed with 400 and captured sanitized error.details; P8 used the winning config (schema + no thinkingConfig) and succeeded!
    const p7b = report.probes.find((p) => p.id === 'P7b')!;
    expect(p7b.ok).toBe(false);
    expect(p7b.httpStatus).toBe(400);
    expect(p7b.errorDetails).toContain('fieldViolations');
    expect(p7b.errorDetails).toContain('thinking_config');
    expect(p7b.errorDetails).not.toContain(secretKey);

    const p8 = report.probes.find((p) => p.id === 'P8')!;
    expect(p8.ok).toBe(true);
    expect(p8.paramsSummary).toContain('tanpa thinkingConfig');

    // Capability profile saved to Dexie settings
    const saved = await settingsRepo.getModelCapability('gemini-3.5-flash-lite');
    expect(saved).toBeDefined();
    expect(saved?.supportsJsonSchema).toBe(true);
    expect(saved?.supportsThinkingBudgetZero).toBe(false);
    expect(saved?.supportsThinkingBudget).toBe(false);
    expect(saved?.supportsThinkingLevel).toBe(false);
    expect(saved?.bestConfig).toEqual({
      structuredMode: 'schema',
      thinkingConfig: null,
    });

    // Formatted clipboard text has no API key
    const reportText = formatDiagnosisReportText(report, secretKey);
    expect(reportText).toContain('P1');
    expect(reportText).toContain('P8');
    expect(reportText).toContain('fieldViolations');
    expect(reportText).not.toContain(secretKey);
    expect(JSON.stringify(report)).not.toContain(secretKey);
  });
});

