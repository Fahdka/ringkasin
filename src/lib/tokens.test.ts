import { describe, expect, it } from 'vitest';
import {
  countTokenFeatures,
  estimateTokens,
  rawTokenEstimate,
  TOKENS_PER_DIGIT_RUN,
  TOKENS_PER_SYMBOL,
  TOKENS_PER_WORD,
  updateCalibration,
} from './tokens';

describe('estimateTokens', () => {
  it('returns 0 for empty text and whitespace', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('   \n\t ')).toBe(0);
  });

  it('counts Indonesian words', () => {
    const f = countTokenFeatures('Sistem operasi mengelola sumber daya perangkat keras.');
    expect(f).toEqual({ words: 7, symbols: 1, digitRuns: 0, cjk: 0 });
    expect(estimateTokens('Sistem operasi mengelola sumber daya perangkat keras.')).toBe(
      Math.ceil(7 * TOKENS_PER_WORD + 1 * TOKENS_PER_SYMBOL),
    );
  });

  it('counts English words with inner apostrophes and hyphens as one word', () => {
    expect(countTokenFeatures("Don't use e-mail").words).toBe(3);
  });

  it('counts mixed Indonesian and English text', () => {
    const f = countTokenFeatures('Algoritma sorting (urutan) memakai queue dan stack.');
    expect(f.words).toBe(7);
    expect(f.symbols).toBe(3);
  });

  it('counts digit runs once each', () => {
    const f = countTokenFeatures('Tahun 2024 bulan 10 nilai 3.14');
    expect(f.digitRuns).toBe(4);
    expect(f.words).toBe(3);
    expect(f.symbols).toBe(1);
    expect(rawTokenEstimate('123 456')).toBe(2 * TOKENS_PER_DIGIT_RUN);
  });

  it('counts each symbol character', () => {
    expect(countTokenFeatures('a → b ≠ c').symbols).toBe(2);
    expect(countTokenFeatures('{[()]}').symbols).toBe(6);
  });

  it('counts CJK characters as 1 each and not as words', () => {
    const f = countTokenFeatures('機械学習 ML');
    expect(f).toEqual({ words: 1, symbols: 0, digitRuns: 0, cjk: 4 });
    expect(rawTokenEstimate('漢字')).toBe(2);
  });

  it('is stable: same input gives same output', () => {
    const text = 'Hukum Newton II: F = m a, dengan m = 2 kg.';
    expect(estimateTokens(text)).toBe(estimateTokens(text));
  });

  it('grows monotonically as text is appended', () => {
    const a = estimateTokens('Pengantar basis data');
    const b = estimateTokens('Pengantar basis data relasional');
    expect(b).toBeGreaterThan(a);
  });

  it('applies the calibration multiplier', () => {
    const text = 'satu dua tiga empat lima enam tujuh delapan sembilan sepuluh';
    expect(estimateTokens(text)).toBe(16);
    expect(estimateTokens(text, 1.5)).toBe(24);
    expect(estimateTokens(text, 0.5)).toBe(8);
  });
});

describe('updateCalibration', () => {
  it('moves the multiplier by alpha toward the observed ratio', () => {
    expect(updateCalibration(1, 120, 100)).toBeCloseTo(1.04, 10);
    expect(updateCalibration(1.2, 100, 100, 0.5)).toBeCloseTo(1.1, 10);
  });
  it('converges toward a steady ratio', () => {
    let m = 1;
    for (let i = 0; i < 60; i += 1) m = updateCalibration(m, 130, 100);
    expect(m).toBeCloseTo(1.3, 3);
  });
  it('ignores invalid observations', () => {
    expect(updateCalibration(1.1, 0, 100)).toBe(1.1);
    expect(updateCalibration(1.1, 100, 0)).toBe(1.1);
    expect(updateCalibration(1.1, Number.NaN, 100)).toBe(1.1);
  });
});
