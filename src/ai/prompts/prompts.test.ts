import { describe, expect, it } from 'vitest';
import {
  buildOutlineSystemPrompt,
  buildReduceSystemPrompt,
  fillTemplate,
  PROMPT_VERSION,
} from './index';

describe('prompts & fillTemplate', () => {
  it('replaces all template variables accurately when exact keys are provided', () => {
    const out = fillTemplate('Halo {{NAMA}}, skor {{SKOR}}.', {
      NAMA: 'Siti',
      SKOR: 95,
    });
    expect(out).toBe('Halo Siti, skor 95.');
    expect(PROMPT_VERSION).toBe('2026-10-24.1');
  });

  it('throws when a required variable is missing or undefined', () => {
    expect(() =>
      fillTemplate('Bagian {{SATU}} dan {{DUA}}', {
        SATU: 'A',
      }),
    ).toThrow(/hilang.*DUA/i);

    expect(() =>
      fillTemplate('Bagian {{SATU}}', {
        SATU: undefined,
      }),
    ).toThrow(/hilang.*SATU/i);
  });

  it('throws when an extra/leftover variable is provided in vars', () => {
    expect(() =>
      fillTemplate('Halo {{NAMA}}', {
        NAMA: 'Budi',
        SISA: 'tidak dipakai',
      }),
    ).toThrow(/tersisa.*SISA/i);
  });

  it('throws when unreplaced {{...}} tokens remain in the output', () => {
    expect(() =>
      fillTemplate('Halo {{NAMA}}', {
        NAMA: 'Nilai {{BOCOR}}',
      }),
    ).toThrow(/belum tergantikan/i);
  });

  it('builds REDUCE system prompt with LANG_RULE, DENSITY_RULE, PRESET_BLOCK, and CUSTOM_BLOCK', () => {
    const prompt = buildReduceSystemPrompt({
      outputLang: 'id',
      density: 'seimbang',
      courseName: 'Sistem Operasi',
      presetId: 'kisi_kisi',
      customInstructions: 'Fokus pada penjadwalan CPU.',
    });

    expect(prompt).toContain('Write in Bahasa Indonesia.');
    expect(prompt).toContain('cover all important items with one clear sentence');
    expect(prompt).toContain('Course: Sistem Operasi');
    expect(prompt).toContain('MODE: EXAM BLUEPRINT (kisi-kisi ujian).');
    expect(prompt).toContain('Fokus pada penjadwalan CPU.');
    expect(prompt).not.toMatch(/\{\{.*\}\}/);
  });

  it('builds OUTLINE system prompt without leftover placeholders', () => {
    const prompt = buildOutlineSystemPrompt({
      maxSections: 20,
      budgetTokens: 12_000,
      outputLang: 'id',
    });
    expect(prompt).toContain('Create between 3 and 20 sections');
    expect(prompt).toContain('12000');
    expect(prompt).toContain('Bahasa Indonesia');
    expect(prompt).not.toMatch(/\{\{.*\}\}/);
  });
});

