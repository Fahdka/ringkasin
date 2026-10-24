/**
 * Token estimation heuristic for mixed Indonesian/English study text (AGENTS.md section 5.5):
 *
 *   tokens ≈ words × 1.6 + symbolChars × 0.6 + digitRuns × 1 + cjkChars × 1
 *
 * - word: a run of letters, optionally joined by an inner apostrophe or hyphen ("don't", "e-mail").
 * - symbolChar: any non-space character that is not a letter, digit, or CJK character.
 * - digitRun: a maximal run of digits ("2024" counts once; "3.14" counts twice).
 * - cjkChar: a Han, Hiragana, Katakana, or Hangul character; counted 1 each and excluded from words.
 *
 * A calibration multiplier (exponential moving average of actual / estimated input tokens)
 * scales the raw estimate. The UI labels every estimate with "≈".
 */

export const TOKENS_PER_WORD = 1.6;
export const TOKENS_PER_SYMBOL = 0.6;
export const TOKENS_PER_DIGIT_RUN = 1;
export const TOKENS_PER_CJK_CHAR = 1;
export const CALIBRATION_ALPHA = 0.2;
export const DEFAULT_CALIBRATION = 1;

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const WORD = /[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*/gu;
const DIGIT_RUN = /\p{N}+/gu;
const LETTER_OR_DIGIT = /[\p{L}\p{M}\p{N}\s]/gu;

export interface TokenBreakdown {
  words: number;
  symbols: number;
  digitRuns: number;
  cjk: number;
}

export function countTokenFeatures(text: string): TokenBreakdown {
  const cjk = text.match(CJK)?.length ?? 0;
  const withoutCjk = text.replace(CJK, ' ');
  const words = withoutCjk.match(WORD)?.length ?? 0;
  const digitRuns = withoutCjk.match(DIGIT_RUN)?.length ?? 0;
  const symbols = withoutCjk.replace(LETTER_OR_DIGIT, '').length;
  return { words, symbols, digitRuns, cjk };
}

/** Uncalibrated estimate, as a real number. */
export function rawTokenEstimate(text: string): number {
  const f = countTokenFeatures(text);
  return (
    f.words * TOKENS_PER_WORD +
    f.symbols * TOKENS_PER_SYMBOL +
    f.digitRuns * TOKENS_PER_DIGIT_RUN +
    f.cjk * TOKENS_PER_CJK_CHAR
  );
}

/** Estimated token count, rounded up, scaled by the calibration multiplier. */
export function estimateTokens(text: string, calibration: number = DEFAULT_CALIBRATION): number {
  if (text === '') return 0;
  return Math.ceil(rawTokenEstimate(text) * calibration);
}

/**
 * Folds one observation (actualInput / estimatedInput) into the moving average.
 * Invalid observations (non-finite or non-positive) leave the multiplier unchanged.
 */
export function updateCalibration(
  previous: number,
  actualInput: number,
  estimatedInput: number,
  alpha: number = CALIBRATION_ALPHA,
): number {
  if (!(actualInput > 0) || !(estimatedInput > 0)) return previous;
  const ratio = actualInput / estimatedInput;
  return alpha * ratio + (1 - alpha) * previous;
}
