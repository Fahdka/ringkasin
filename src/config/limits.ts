/** Numeric limits from AGENTS.md. Every other module imports its limits from here. */

export const CHUNK_LIMITS = {
  targetTokens: 6_000,
  maxTokens: 8_000,
  minTokens: 800,
} as const;

export const OUTPUT_CAPS = {
  /** Base visible output cap per chunk for Map/Vision/Outline (AGENTS.md 6.3: 1,500 tokens). */
  mapTokens: 1_500,
  /** Base visible output cap per section for Reduce (AGENTS.md 6.3: 3,500 tokens). */
  reduceTokens: 3_500,
  /** Explicit per-phase visible output caps before thinking allowance. */
  outputCap: {
    vision: 1_500,
    map: 1_500,
    outline: 1_500,
    reduce: 3_500,
  },
  /**
   * Thinking token allowance per phase.
   * In Gemini 2.5+ and 3.x models, `thoughtsTokenCount` is billed against `maxOutputTokens`.
   * Even when `thinkingBudget: 0` is requested, models that enforce mandatory minimal thinking
   * need headroom above `outputCap` so JSON output is not truncated with `MAX_TOKENS`.
   */
  thinkingAllowance: {
    vision: 1_024,
    map: 2_048,
    outline: 2_048,
    reduce: 4_096,
  },
  /** Effective `maxOutputTokens` (`outputCap + thinkingAllowance`) sent to the provider per phase. */
  effectiveMaxOutputTokens: {
    vision: 1_500 + 1_024,
    map: 1_500 + 2_048,
    outline: 1_500 + 2_048,
    reduce: 3_500 + 4_096,
  },
  /** Truncation retry multiplies the output cap by this factor. */
  truncationRetryFactor: 1.5,
} as const;

/**
 * Per-phase `thinkingConfig` sent to `@google/genai` `GenerateContentConfig.thinkingConfig`.
 * - Map, Vision, and Outline disable/minimize thinking (`thinkingBudget: 0`) for fast deterministic extraction.
 * - Reduce uses a low thinking budget (`thinkingBudget: 1_024`) to aid synthesis without exhausting `maxOutputTokens`.
 */
export const THINKING_CONFIG_BY_PHASE = {
  vision: { thinkingBudget: 0 },
  map: { thinkingBudget: 0 },
  outline: { thinkingBudget: 0 },
  reduce: { thinkingBudget: 1_024 },
} as const;

export const REDUCE_LIMITS = {
  maxInputTokens: 12_000,
} as const;

export const CONCURRENCY = {
  map: 3,
  vision: 2,
  reduce: 2,
  outline: 1,
} as const;

export const CONCURRENCY_BY_MODE = {
  free: {
    map: 2,
    vision: 1,
    reduce: 1,
    outline: 1,
  },
  quality: {
    map: 3,
    vision: 2,
    reduce: 2,
    outline: 1,
  },
  custom: {
    map: 2,
    vision: 1,
    reduce: 1,
    outline: 1,
  },
} as const;

export const RETRY = {
  maxAttempts: 6,
  baseDelayMs: 2_000,
  maxDelayMs: 60_000,
  /** Max repair attempts after invalid JSON or schema failure. */
  maxRepairAttempts: 2,
  /** Max retries after a truncated response. */
  maxTruncationRetries: 1,
} as const;

export const CACHE = {
  ttlSeconds: 3_600,
} as const;

export const INGEST_LIMITS = {
  /** Max file size in bytes (50MB for documents, 25MB for images). */
  maxDocSizeBytes: 50 * 1024 * 1024,
  maxImageSizeBytes: 25 * 1024 * 1024,
  /** Max PDF size whose raw ArrayBuffer is persisted in IndexedDB for post-refresh Vision rendering (25MB). */
  maxStoredPdfBufferBytes: 25 * 1024 * 1024,
  /** Text sources are split into pages of about this many characters. */
  textPageChars: 3_000,
  /** PDF/image pages are marked needsVision below this many cleaned characters. */
  visionMinChars: 40,
  /** Max width of rendered vision images, in pixels. */
  imageMaxWidth: 1_600,
  pdfPageJpegQuality: 0.8,
  photoJpegQuality: 0.82,
  /** PDF parsing yields to the event loop every N pages. */
  pdfYieldEveryPages: 5,
} as const;

export const CLEAN_LIMITS = {
  headerFooterMinPages: 3,
  headerFooterLines: 3,
  headerFooterRatio: 0.4,
  boilerplateMaxWords: 25,
  buildUpContainment: 0.8,
} as const;

export const DEDUP_LIMITS = {
  minHashPermutations: 64,
  shingleWords: 4,
  jaccardThreshold: 0.85,
  minParagraphWords: 8,
} as const;
