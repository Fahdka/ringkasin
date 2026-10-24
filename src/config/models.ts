import { CONCURRENCY_BY_MODE } from './limits';

/**
 * Model fallbacks, mode definitions, and dynamic selection utilities.
 *
 * NOTE (2026-10-24):
 * - Model ID constants below are UNVERIFIED FALLBACKS ONLY ("belum terverifikasi" terhadap
 *   katalog akun pengguna saat runtime karena ketersediaan model bergantung pada tier API key).
 * - Kebenaran daftar model diambil secara dinamis melalui `provider.listModels()` ("Muat daftar model"),
 *   dan `pickModelsForMode` memilih model sesuai mode yang dipilih pengguna:
 *   1. Mode Gratis (`free`): Map/Vision memakai `flash-lite` terbaru (fallback `flash` terbaru),
 *      Outline/Reduce memakai `flash` terbaru (bukan `pro`).
 *   2. Mode Kualitas (`quality`): Map/Vision memakai `flash` terbaru,
 *      Outline/Reduce memakai `pro`/flagship tertinggi yang tersedia.
 */

export type ModelMode = 'free' | 'quality' | 'custom';

export const DEFAULT_MODEL_MODE: ModelMode = 'free';

export interface ModelOption {
  id: string;
  displayName: string;
}

/** Fallback default untuk Map & Vision di Mode Gratis (belum terverifikasi). */
export const FALLBACK_FREE_MAP_MODEL = 'gemini-2.5-flash-lite';

/** Fallback default untuk Map & Vision (belum terverifikasi; gunakan "Muat daftar model" di Pengaturan). */
export const FALLBACK_MAP_MODEL = 'gemini-2.5-flash';

/** Fallback default untuk Outline & Reduce di Mode Kualitas (belum terverifikasi; gunakan "Muat daftar model"). */
export const FALLBACK_REDUCE_MODEL = 'gemini-2.5-pro';

/** Fallback default untuk Vision (sama dengan Map). */
export const FALLBACK_VISION_MODEL = FALLBACK_MAP_MODEL;

export const FALLBACK_MODELS: readonly ModelOption[] = [
  {
    id: 'gemini-2.5-flash-lite',
    displayName: 'Gemini 2.5 Flash-Lite (Fallback — belum terverifikasi)',
  },
  { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash (Fallback — belum terverifikasi)' },
  { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro (Fallback — belum terverifikasi)' },
  { id: 'gemini-2.0-flash', displayName: 'Gemini 2.0 Flash (Fallback — belum terverifikasi)' },
];

export const MODE_META: Record<
  ModelMode,
  {
    label: string;
    info: string;
  }
> = {
  free: {
    label: 'Mode Gratis',
    info: 'Tier gratis memiliki batas kecepatan (rate limit) ketat dan isi materi yang dikirim dapat digunakan Google untuk meningkatkan produk.',
  },
  quality: {
    label: 'Mode Kualitas',
    info: 'Model penalaran tinggi (Pro) memerlukan API key dengan billing aktif (Pay-as-you-go) di Google AI Studio.',
  },
  custom: {
    label: 'Kustom',
    info: 'Kombinasi model disesuaikan secara manual oleh pengguna.',
  },
};

export function getConcurrencyForMode(mode: ModelMode) {
  return CONCURRENCY_BY_MODE[mode];
}

/**
 * Default configurable threshold before attempting `caches.create`.
 * Sumber: `node_modules/@google/genai/dist/genai.d.ts` tidak mendefinisikan konstanta batas minimum
 * token per model, dan batas server bergantung pada keluarga model (mis. 4.096 atau 32.768 token).
 * Nilai ini dapat dikonfigurasi di Settings (`explicitCacheMinTokens`), dan kegagalan HTTP 400
 * terkait batas minimum akan ditangkap serta diingat per model di Dexie.
 */
export const DEFAULT_EXPLICIT_CACHE_MIN_TOKENS = 4_096;

/**
 * Extracts a numeric version score from a model ID (e.g. "gemini-2.5-pro" -> 2.5, "gemini-3.8-flash" -> 3.8)
 * so newer model generations sort first.
 */
export function parseModelVersionScore(id: string): number {
  const lower = id.toLowerCase();
  const match = lower.match(/gemini-(\d+(?:\.\d+)?)/);
  const version = match?.[1] ? parseFloat(match[1]) : 0;
  const stabilityBonus =
    lower.includes('exp') || lower.includes('preview') ? 0 : 0.01;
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

export function isLiteModel(id: string): boolean {
  const lower = id.toLowerCase();
  return lower.includes('flash-lite') || lower.includes('-lite');
}

export function isFullFlashModel(id: string): boolean {
  const lower = id.toLowerCase();
  return lower.includes('flash') && !isLiteModel(lower);
}

export function isProOrFlagshipModel(id: string): boolean {
  const lower = id.toLowerCase();
  return lower.includes('pro') || lower.includes('ultra');
}

/**
 * Selects the newest available models for the requested mode ('free' or 'quality')
 * from a dynamically fetched `listModels()` result:
 * - `free`:
 *   - `mapModel` & `visionModel`: newest `flash-lite` (fallback to newest `flash`).
 *   - `reduceModel`: newest full `flash` (NOT `pro`).
 * - `quality`:
 *   - `mapModel` & `visionModel`: newest full `flash` (fallback to `flash-lite`).
 *   - `reduceModel`: newest `pro` / flagship model.
 */
export function pickModelsForMode(
  models: readonly ModelOption[],
  mode: 'free' | 'quality',
): {
  mapModel: string;
  reduceModel: string;
  visionModel: string;
} {
  const candidates = models.filter((m) => !isExcludedSpecialModel(m.id));

  const liteCandidates = candidates
    .filter((m) => isLiteModel(m.id))
    .sort((a, b) => parseModelVersionScore(b.id) - parseModelVersionScore(a.id));

  const fullFlashCandidates = candidates
    .filter((m) => isFullFlashModel(m.id))
    .sort((a, b) => parseModelVersionScore(b.id) - parseModelVersionScore(a.id));

  const anyFlashCandidates = candidates
    .filter((m) => {
      const lower = m.id.toLowerCase();
      return lower.includes('flash') || lower.includes('lite');
    })
    .sort((a, b) => parseModelVersionScore(b.id) - parseModelVersionScore(a.id));

  const proCandidates = candidates
    .filter((m) => isProOrFlagshipModel(m.id))
    .sort((a, b) => parseModelVersionScore(b.id) - parseModelVersionScore(a.id));

  if (mode === 'free') {
    const mapModel =
      liteCandidates[0]?.id ??
      fullFlashCandidates[0]?.id ??
      anyFlashCandidates[0]?.id ??
      candidates[0]?.id ??
      FALLBACK_FREE_MAP_MODEL;

    const reduceModel =
      fullFlashCandidates[0]?.id ??
      anyFlashCandidates[0]?.id ??
      candidates[0]?.id ??
      FALLBACK_MAP_MODEL;

    return {
      mapModel,
      reduceModel,
      visionModel: mapModel,
    };
  }

  // mode === 'quality'
  const mapModel =
    fullFlashCandidates[0]?.id ??
    anyFlashCandidates[0]?.id ??
    candidates[0]?.id ??
    FALLBACK_MAP_MODEL;

  const reduceModel =
    proCandidates[0]?.id ??
    fullFlashCandidates[0]?.id ??
    candidates[0]?.id ??
    FALLBACK_REDUCE_MODEL;

  return {
    mapModel,
    reduceModel,
    visionModel: mapModel,
  };
}

/**
 * Picks quality-tier defaults (newest `flash` for Map/Vision, newest `pro` for Reduce).
 */
export function pickDefaultModels(models: readonly ModelOption[]): {
  mapModel: string;
  reduceModel: string;
  visionModel: string;
} {
  return pickModelsForMode(models, 'quality');
}

export function detectModelMode(
  current: { mapModel: string; reduceModel: string; visionModel: string },
  availableModels: readonly ModelOption[],
): ModelMode {
  const sourceList = availableModels.length > 0 ? availableModels : FALLBACK_MODELS;
  const freePick = pickModelsForMode(sourceList, 'free');
  if (
    current.mapModel === freePick.mapModel &&
    current.reduceModel === freePick.reduceModel &&
    current.visionModel === freePick.visionModel
  ) {
    return 'free';
  }

  const qualityPick = pickModelsForMode(sourceList, 'quality');
  if (
    current.mapModel === qualityPick.mapModel &&
    current.reduceModel === qualityPick.reduceModel &&
    current.visionModel === qualityPick.visionModel
  ) {
    return 'quality';
  }

  return 'custom';
}

export function isModelInList(modelId: string, models: readonly ModelOption[]): boolean {
  if (!modelId.trim() || models.length === 0) return true;
  return models.some((m) => m.id === modelId.trim());
}
