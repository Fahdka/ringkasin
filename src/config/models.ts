/**
 * Model fallbacks and dynamic selection utilities.
 *
 * NOTE (2026-10-24):
 * - Model ID constants below are UNVERIFIED FALLBACKS ONLY ("belum terverifikasi" terhadap
 *   katalog akun pengguna saat runtime karena halaman dokumentasi model di-render sisi klien
 *   dan ketersediaan model bergantung pada tier API key).
 * - Kebenaran daftar model diambil secara dinamis melalui `provider.listModels()` ("Muat daftar model"),
 *   dan `pickDefaultModels` memilih versi terbaru dari keluarga `flash`/`lite` untuk Map & Vision
 *   serta keluarga `pro` untuk Outline & Reduce.
 */

export interface ModelOption {
  id: string;
  displayName: string;
}

/** Fallback default untuk Map & Vision (belum terverifikasi; gunakan "Muat daftar model" di Pengaturan). */
export const FALLBACK_MAP_MODEL = 'gemini-2.5-flash';

/** Fallback default untuk Outline & Reduce (belum terverifikasi; gunakan "Muat daftar model" di Pengaturan). */
export const FALLBACK_REDUCE_MODEL = 'gemini-2.5-pro';

/** Fallback default untuk Vision (sama dengan Map). */
export const FALLBACK_VISION_MODEL = FALLBACK_MAP_MODEL;

export const FALLBACK_MODELS: readonly ModelOption[] = [
  { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash (Fallback — belum terverifikasi)' },
  { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro (Fallback — belum terverifikasi)' },
  { id: 'gemini-2.0-flash', displayName: 'Gemini 2.0 Flash (Fallback — belum terverifikasi)' },
];

/**
 * Default configurable threshold before attempting `caches.create`.
 * Sumber: `node_modules/@google/genai/dist/genai.d.ts` tidak mendefinisikan konstanta batas minimum
 * token per model, dan batas server bergantung pada keluarga model (mis. 4.096 atau 32.768 token).
 * Nilai ini dapat dikonfigurasi di Settings (`explicitCacheMinTokens`), dan kegagalan HTTP 400
 * terkait batas minimum akan ditangkap serta diingat per model di Dexie.
 */
export const DEFAULT_EXPLICIT_CACHE_MIN_TOKENS = 4_096;

/**
 * Extracts a numeric version score from a model ID (e.g. "gemini-2.5-pro" -> 2.5, "gemini-3.0-flash" -> 3.0)
 * so newer model generations sort first.
 */
export function parseModelVersionScore(id: string): number {
  const lower = id.toLowerCase();
  const match = lower.match(/gemini-(\d+(?:\.\d+)?)/);
  const version = match?.[1] ? parseFloat(match[1]) : 0;
  // Slightly prefer stable release names over exp/preview of the same version
  const stabilityBonus =
    lower.includes('exp') || lower.includes('preview') ? 0 : 0.01;
  // For fast tier, slightly prefer full flash over lite of the same version
  const flashBonus = lower.includes('lite') ? 0 : 0.005;
  return version + stabilityBonus + flashBonus;
}

function isExcludedSpecialModel(id: string): boolean {
  const lower = id.toLowerCase();
  return (
    lower.includes('embedding') ||
    lower.includes('imagen') ||
    lower.includes('veo') ||
    lower.includes('aqa') ||
    lower.includes('tts') ||
    lower.includes('audio') ||
    lower.includes('thinking')
  );
}

/**
 * Selects the newest available models from a dynamically fetched `listModels()` result:
 * - `mapModel` & `visionModel`: newest model from the `flash` / `lite` family.
 * - `reduceModel`: newest model from the `pro` family.
 */
export function pickDefaultModels(models: readonly ModelOption[]): {
  mapModel: string;
  reduceModel: string;
  visionModel: string;
} {
  const candidates = models.filter((m) => !isExcludedSpecialModel(m.id));

  const fastCandidates = candidates
    .filter((m) => {
      const lower = m.id.toLowerCase();
      return lower.includes('flash') || lower.includes('lite');
    })
    .sort((a, b) => parseModelVersionScore(b.id) - parseModelVersionScore(a.id));

  const proCandidates = candidates
    .filter((m) => m.id.toLowerCase().includes('pro'))
    .sort((a, b) => parseModelVersionScore(b.id) - parseModelVersionScore(a.id));

  const mapModel = fastCandidates[0]?.id ?? candidates[0]?.id ?? FALLBACK_MAP_MODEL;
  const reduceModel = proCandidates[0]?.id ?? fastCandidates[0]?.id ?? FALLBACK_REDUCE_MODEL;

  return {
    mapModel,
    reduceModel,
    visionModel: mapModel,
  };
}

export function isModelInList(modelId: string, models: readonly ModelOption[]): boolean {
  if (!modelId.trim() || models.length === 0) return true;
  return models.some((m) => m.id === modelId.trim());
}

