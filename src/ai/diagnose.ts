import { MapOutput, toGeminiJsonSchema } from '../ast/schema';
import { OUTPUT_CAPS } from '../config/limits';
import {
  GeminiProvider,
  saveModelCapabilityProfile,
  type RawProbeRequest,
  type RawProbeResponse,
} from './gemini';
import { MAP_SYSTEM } from './prompts';
import {
  ProviderError,
  redactApiKey,
  type AIProvider,
  type ModelCapabilityProfile,
  type ThinkingConfigInput,
} from './provider';
import { defaultSleep } from './retry';

export type ProbeId =
  | 'P1'
  | 'P2'
  | 'P3'
  | 'P4'
  | 'P5'
  | 'P6'
  | 'P7a'
  | 'P7b'
  | 'P7c'
  | 'P7d'
  | 'P7e'
  | 'P8';

export interface ProbeResult {
  id: ProbeId;
  label: string;
  paramsSummary: string;
  ok: boolean;
  httpStatus?: number;
  googleStatus?: string;
  apiMessage?: string;
  errorDetails?: string;
  finishReason?: string;
  inputTokens: number;
  outputTokens: number;
  thoughtsTokens: number;
  durationMs: number;
}

export interface DiagnosisReport {
  model: string;
  startedAt: number;
  finishedAt: number;
  probes: ProbeResult[];
  profile: ModelCapabilityProfile;
}

export const DIAGNOSIS_DELAY_MS = 1_500;

export const SMALL_PROBE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    a: { type: 'string' },
  },
  required: ['a'],
} as const;

export const MAP_PROBE_SAMPLE_TEXT =
  'Halaman 1: Basis data relasional menyimpan data dalam tabel (relasi) yang terdiri atas baris (tuple) dan kolom (atribut). Kunci primer (primary key) mengidentifikasi setiap baris secara unik.';

export interface RunModelDiagnosisOptions {
  model: string;
  apiKey?: string;
  provider?: AIProvider;
  executeProbe?: (req: RawProbeRequest) => Promise<RawProbeResponse>;
  delayMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
  onProbeComplete?: (result: ProbeResult, allSoFar: ProbeResult[]) => void;
}

export function deriveCapabilityProfileFromProbes(
  probes: readonly ProbeResult[],
  now = Date.now(),
): ModelCapabilityProfile {
  const byId = new Map<ProbeId, ProbeResult>(probes.map((p) => [p.id, p]));

  const p5 = byId.get('P5');
  const p6 = byId.get('P6');
  const p7b = byId.get('P7b');
  const p7c = byId.get('P7c');
  const p7d = byId.get('P7d');
  const p7e = byId.get('P7e');
  const p8 = byId.get('P8');

  const supportsJsonSchema = p6 ? p6.ok : p5 ? p5.ok : undefined;
  const supportsThinkingBudgetZero = p7b ? p7b.ok : undefined;
  const supportsThinkingBudget = p7c ? p7c.ok : p7b?.ok ? true : undefined;
  const supportsThinkingLevel =
    p7d !== undefined || p7e !== undefined ? Boolean(p7d?.ok || p7e?.ok) : undefined;

  let bestThinking: ThinkingConfigInput | null;
  if (p7b?.ok) {
    bestThinking = { thinkingBudget: 0 };
  } else if (p7d?.ok) {
    bestThinking = { thinkingLevel: 'MINIMAL' };
  } else if (p7e?.ok) {
    bestThinking = { thinkingLevel: 'LOW' };
  } else if (p7c?.ok) {
    bestThinking = { thinkingBudget: 1_024 };
  } else {
    bestThinking = null;
  }

  const structuredMode: 'schema' | 'json_fallback' =
    supportsJsonSchema === false ? 'json_fallback' : 'schema';

  // If P8 ran and failed with schema, fallback structuredMode to json_fallback
  const finalStructuredMode: 'schema' | 'json_fallback' =
    p8 && !p8.ok && structuredMode === 'schema' && p5 && !p5.ok
      ? 'json_fallback'
      : structuredMode;

  return {
    ...(supportsJsonSchema !== undefined ? { supportsJsonSchema } : {}),
    ...(supportsThinkingBudgetZero !== undefined ? { supportsThinkingBudgetZero } : {}),
    ...(supportsThinkingBudget !== undefined ? { supportsThinkingBudget } : {}),
    ...(supportsThinkingLevel !== undefined ? { supportsThinkingLevel } : {}),
    bestConfig: {
      structuredMode: finalStructuredMode,
      thinkingConfig: bestThinking,
    },
    checkedAt: now,
  };
}

function formatThinkingParamSummary(cfg: ThinkingConfigInput | null | undefined): string {
  if (!cfg) return 'tanpa thinkingConfig';
  if (cfg.thinkingBudget !== undefined) return `thinkingConfig={thinkingBudget:${cfg.thinkingBudget}}`;
  if (cfg.thinkingLevel !== undefined) return `thinkingConfig={thinkingLevel:"${cfg.thinkingLevel}"}`;
  return 'thinkingConfig={}';
}

export async function runModelDiagnosis(
  options: RunModelDiagnosisOptions,
): Promise<DiagnosisReport> {
  const model = options.model.trim();
  const knownKey = options.apiKey?.trim();
  const delayMs = options.delayMs ?? DIAGNOSIS_DELAY_MS;
  const sleepFn = options.sleep ?? defaultSleep;
  const provider =
    options.provider ?? (knownKey ? new GeminiProvider(knownKey) : undefined);

  const runProbeFn: (req: RawProbeRequest) => Promise<RawProbeResponse> =
    options.executeProbe ??
    (provider
      ? async (req) => {
          if (
            'executeRawProbe' in provider &&
            typeof (provider as GeminiProvider).executeRawProbe === 'function'
          ) {
            return (provider as GeminiProvider).executeRawProbe(req);
          }
          const res = await provider.generateText({
            model: req.model,
            system: req.system ?? '',
            parts: req.parts,
            maxOutputTokens: req.maxOutputTokens ?? 256,
            temperature: req.temperature ?? 0.1,
            thinkingConfig: req.thinkingConfig ?? undefined,
            signal: req.signal,
          });
          return {
            text: res.text,
            usage: res.usage,
            diagnostics: {
              httpStatus: 200,
              finishReason: 'STOP',
              promptTokenCount: res.usage.inputTokens,
              candidatesTokenCount: res.usage.outputTokens,
              thoughtsTokenCount: res.usage.thoughtsTokens ?? 0,
              model: req.model,
            },
          };
        }
      : () => {
          throw new ProviderError('auth', 'API key belum diatur untuk diagnosa.');
        });

  const startedAt = Date.now();
  const results: ProbeResult[] = [];
  const mapJsonSchema = toGeminiJsonSchema(MapOutput);
  const mapMaxTokens = OUTPUT_CAPS.effectiveMaxOutputTokens.map;
  const mapTemp = 0.1;
  const baseSystem = 'Anda adalah asisten pengujian API Ringkasin. Jawab singkat dan padat.';

  const preProbes: Array<{
    id: ProbeId;
    label: string;
    paramsSummary: string;
    buildRequest: () => RawProbeRequest;
  }> = [
    {
      id: 'P1',
      label: 'Teks polos tanpa config',
      paramsSummary: 'contents saja (tanpa config)',
      buildRequest: () => ({
        model,
        parts: [{ kind: 'text', text: 'Balas dengan satu kata: OK' }],
        signal: options.signal,
      }),
    },
    {
      id: 'P2',
      label: '+ systemInstruction',
      paramsSummary: 'systemInstruction',
      buildRequest: () => ({
        model,
        system: baseSystem,
        parts: [{ kind: 'text', text: 'Balas dengan satu kata: OK' }],
        signal: options.signal,
      }),
    },
    {
      id: 'P3',
      label: '+ temperature & maxOutputTokens',
      paramsSummary: `systemInstruction, temperature=${mapTemp}, maxOutputTokens=${mapMaxTokens}`,
      buildRequest: () => ({
        model,
        system: baseSystem,
        temperature: mapTemp,
        maxOutputTokens: mapMaxTokens,
        parts: [{ kind: 'text', text: 'Balas dengan satu kata: OK' }],
        signal: options.signal,
      }),
    },
    {
      id: 'P4',
      label: '+ responseMimeType application/json',
      paramsSummary: `P3 + responseMimeType="application/json" (tanpa skema)`,
      buildRequest: () => ({
        model,
        system: baseSystem,
        temperature: mapTemp,
        maxOutputTokens: mapMaxTokens,
        responseMimeType: 'application/json',
        parts: [{ kind: 'text', text: 'Kembalikan objek JSON: {"a":"ok"}' }],
        signal: options.signal,
      }),
    },
    {
      id: 'P5',
      label: '+ responseJsonSchema kecil',
      paramsSummary: 'P4 + responseJsonSchema={type:object, properties:{a:string}, required:[a]}',
      buildRequest: () => ({
        model,
        system: baseSystem,
        temperature: mapTemp,
        maxOutputTokens: mapMaxTokens,
        responseMimeType: 'application/json',
        responseJsonSchema: SMALL_PROBE_JSON_SCHEMA,
        parts: [{ kind: 'text', text: 'Kembalikan objek JSON dengan field a="ok".' }],
        signal: options.signal,
      }),
    },
    {
      id: 'P6',
      label: '+ responseJsonSchema MapOutput asli',
      paramsSummary: 'P4 + responseJsonSchema=toGeminiJsonSchema(MapOutput)',
      buildRequest: () => ({
        model,
        system: baseSystem,
        temperature: mapTemp,
        maxOutputTokens: mapMaxTokens,
        responseMimeType: 'application/json',
        responseJsonSchema: mapJsonSchema,
        parts: [
          {
            kind: 'text',
            text: 'Ekstrak 1 node singkat dari kalimat ini: Air mendidih pada 100 derajat Celcius (halaman 1).',
          },
        ],
        signal: options.signal,
      }),
    },
    {
      id: 'P7a',
      label: 'Varian thinking: tanpa thinkingConfig',
      paramsSummary: 'Baseline P3 + tanpa thinkingConfig',
      buildRequest: () => ({
        model,
        system: baseSystem,
        temperature: mapTemp,
        maxOutputTokens: mapMaxTokens,
        thinkingConfig: null,
        parts: [{ kind: 'text', text: 'Balas dengan satu kata: OK' }],
        signal: options.signal,
      }),
    },
    {
      id: 'P7b',
      label: 'Varian thinking: thinkingBudget=0',
      paramsSummary: 'Baseline P3 + thinkingConfig={thinkingBudget:0}',
      buildRequest: () => ({
        model,
        system: baseSystem,
        temperature: mapTemp,
        maxOutputTokens: mapMaxTokens,
        thinkingConfig: { thinkingBudget: 0 },
        parts: [{ kind: 'text', text: 'Balas dengan satu kata: OK' }],
        signal: options.signal,
      }),
    },
    {
      id: 'P7c',
      label: 'Varian thinking: thinkingBudget=1024',
      paramsSummary: 'Baseline P3 + thinkingConfig={thinkingBudget:1024}',
      buildRequest: () => ({
        model,
        system: baseSystem,
        temperature: mapTemp,
        maxOutputTokens: mapMaxTokens,
        thinkingConfig: { thinkingBudget: 1_024 },
        parts: [{ kind: 'text', text: 'Balas dengan satu kata: OK' }],
        signal: options.signal,
      }),
    },
    {
      id: 'P7d',
      label: 'Varian thinking: thinkingLevel=MINIMAL',
      paramsSummary: 'Baseline P3 + thinkingConfig={thinkingLevel:"MINIMAL"}',
      buildRequest: () => ({
        model,
        system: baseSystem,
        temperature: mapTemp,
        maxOutputTokens: mapMaxTokens,
        thinkingConfig: { thinkingLevel: 'MINIMAL' },
        parts: [{ kind: 'text', text: 'Balas dengan satu kata: OK' }],
        signal: options.signal,
      }),
    },
    {
      id: 'P7e',
      label: 'Varian thinking: thinkingLevel=LOW',
      paramsSummary: 'Baseline P3 + thinkingConfig={thinkingLevel:"LOW"}',
      buildRequest: () => ({
        model,
        system: baseSystem,
        temperature: mapTemp,
        maxOutputTokens: mapMaxTokens,
        thinkingConfig: { thinkingLevel: 'LOW' },
        parts: [{ kind: 'text', text: 'Balas dengan satu kata: OK' }],
        signal: options.signal,
      }),
    },
  ];

  const executeSingleProbe = async (spec: {
    id: ProbeId;
    label: string;
    paramsSummary: string;
    buildRequest: () => RawProbeRequest;
    validateJson?: (text: string) => void;
  }): Promise<ProbeResult> => {
    const t0 = Date.now();
    try {
      const res = await runProbeFn(spec.buildRequest());
      if (spec.validateJson) {
        spec.validateJson(res.text);
      }
      const durationMs = Math.max(0, Date.now() - t0);
      return {
        id: spec.id,
        label: spec.label,
        paramsSummary: spec.paramsSummary,
        ok: true,
        httpStatus: res.diagnostics.httpStatus ?? 200,
        finishReason: res.diagnostics.finishReason ?? 'STOP',
        inputTokens: res.usage.inputTokens,
        outputTokens: res.usage.outputTokens,
        thoughtsTokens: res.usage.thoughtsTokens ?? 0,
        durationMs,
      };
    } catch (err: unknown) {
      const durationMs = Math.max(0, Date.now() - t0);
      const pe =
        err instanceof ProviderError
          ? err
          : new ProviderError(
              'server',
              err instanceof Error ? err.message : String(err ?? 'Kesalahan tidak dikenal'),
            );
      const diag = pe.diagnostics;
      return {
        id: spec.id,
        label: spec.label,
        paramsSummary: spec.paramsSummary,
        ok: false,
        httpStatus: diag?.httpStatus ?? pe.status,
        ...(diag?.googleStatus ? { googleStatus: redactApiKey(diag.googleStatus, knownKey) } : {}),
        apiMessage: redactApiKey(diag?.apiMessage ?? pe.message, knownKey),
        ...(diag?.errorDetails
          ? { errorDetails: redactApiKey(diag.errorDetails, knownKey) }
          : {}),
        ...(diag?.finishReason ? { finishReason: diag.finishReason } : {}),
        inputTokens: diag?.promptTokenCount ?? 0,
        outputTokens: diag?.candidatesTokenCount ?? 0,
        thoughtsTokens: diag?.thoughtsTokenCount ?? 0,
        durationMs,
      };
    }
  };

  for (let i = 0; i < preProbes.length; i++) {
    if (options.signal?.aborted) {
      throw new ProviderError('aborted', 'Diagnosa dibatalkan oleh pengguna.');
    }
    if (i > 0 && delayMs > 0) {
      await sleepFn(delayMs, options.signal);
    }
    const probeResult = await executeSingleProbe(preProbes[i]!);
    results.push(probeResult);
    options.onProbeComplete?.(probeResult, [...results]);
  }

  // Derive preliminary profile from P1..P7e to configure P8 (real Map call with winning config)
  const preliminaryProfile = deriveCapabilityProfileFromProbes(results);
  const useSchemaInP8 = preliminaryProfile.bestConfig?.structuredMode !== 'json_fallback';
  const bestThinkingInP8 = preliminaryProfile.bestConfig?.thinkingConfig ?? null;

  if (options.signal?.aborted) {
    throw new ProviderError('aborted', 'Diagnosa dibatalkan oleh pengguna.');
  }
  if (delayMs > 0) {
    await sleepFn(delayMs, options.signal);
  }

  const p8ParamsSummary = `MAP_SYSTEM + ${
    useSchemaInP8 ? 'responseJsonSchema(MapOutput)' : 'JSON mode (skema di prompt)'
  } + ${formatThinkingParamSummary(bestThinkingInP8)}`;

  const p8Result = await executeSingleProbe({
    id: 'P8',
    label: 'Panggilan Map nyata (konfigurasi lolos)',
    paramsSummary: p8ParamsSummary,
    buildRequest: () => ({
      model,
      system: MAP_SYSTEM,
      temperature: mapTemp,
      maxOutputTokens: mapMaxTokens,
      responseMimeType: 'application/json',
      ...(useSchemaInP8 ? { responseJsonSchema: mapJsonSchema } : {}),
      thinkingConfig: bestThinkingInP8,
      parts: useSchemaInP8
        ? [{ kind: 'text', text: MAP_PROBE_SAMPLE_TEXT }]
        : [
            { kind: 'text', text: MAP_PROBE_SAMPLE_TEXT },
            {
              text: `\nReturn valid JSON matching this JSON Schema:\n${JSON.stringify(mapJsonSchema)}`,
              kind: 'text',
            },
          ],
      signal: options.signal,
    }),
    validateJson: (rawText: string) => {
      const trimmed = rawText
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
        .trim();
      const parsed: unknown = JSON.parse(trimmed);
      const checked = MapOutput.safeParse(parsed);
      if (!checked.success) {
        throw new ProviderError(
          'invalid_output',
          `Validasi Zod MapOutput gagal: ${checked.error.issues[0]?.message ?? 'tidak valid'}`,
          200,
        );
      }
    },
  });

  results.push(p8Result);
  options.onProbeComplete?.(p8Result, [...results]);

  const finishedAt = Date.now();
  const finalProfile = deriveCapabilityProfileFromProbes(results, finishedAt);
  await saveModelCapabilityProfile(model, finalProfile);

  return {
    model,
    startedAt,
    finishedAt,
    probes: results,
    profile: finalProfile,
  };
}

export function formatDiagnosisReportText(report: DiagnosisReport, knownKey?: string): string {
  const lines: string[] = [
    `Diagnosa API Ringkasin — Model: ${report.model}`,
    `Waktu: ${new Date(report.finishedAt).toISOString()}`,
    `Profil Kemampuan: supportsJsonSchema=${String(report.profile.supportsJsonSchema)}, supportsThinkingBudgetZero=${String(report.profile.supportsThinkingBudgetZero)}, supportsThinkingBudget=${String(report.profile.supportsThinkingBudget)}, supportsThinkingLevel=${String(report.profile.supportsThinkingLevel)}, bestStructuredMode=${report.profile.bestConfig?.structuredMode ?? '-'}, bestThinking=${JSON.stringify(report.profile.bestConfig?.thinkingConfig ?? null)}`,
    '',
    'Probe | Parameter | Hasil | finishReason | Token (in/out/thoughts) | Durasi',
    '--- | --- | --- | --- | --- | ---',
  ];

  for (const p of report.probes) {
    const statusText = p.ok
      ? 'OK (HTTP 200)'
      : `GAGAL (HTTP ${p.httpStatus ?? '-'}): ${p.apiMessage ?? '-'}${
          p.errorDetails ? ` [details: ${p.errorDetails}]` : ''
        }`;
    const tokensText = `${p.inputTokens}/${p.outputTokens}/${p.thoughtsTokens}`;
    lines.push(
      `${p.id} (${p.label}) | ${p.paramsSummary} | ${statusText} | ${p.finishReason ?? '-'} | ${tokensText} | ${p.durationMs} ms`,
    );
  }

  return redactApiKey(lines.join('\n'), knownKey);
}
