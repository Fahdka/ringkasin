import type { Density, PresetId } from '../../config/presets';

export const PROMPT_VERSION = '2026-10-24.1';

export const MAP_SYSTEM = `You compress study material into dense knowledge nodes.
Input: one chunk of cleaned course text with page markers like [p12].
Output: JSON matching the schema.

Rules:
- Keep every definition, formula, number, named entity, comparison, step sequence, and worked example. Drop filler, agendas, objectives, greetings, references, and repeated content.
- Use only what the chunk says. Never add outside knowledge or interpretation.
- keyPoints: each at most 25 words, one fact per point, source terminology preserved.
- formulas: LaTeX in "latex", plain-language meaning in "meaning".
- comparisons: only when the source contrasts two or more things; list the items and the differences.
- emphasis=true when the source stresses the topic (title slide, bold, repeated, "penting", "important", "note", "perhatikan", "catat").
- pages.from/to: the page markers covered by that node.
- Create 1 to 12 nodes, one per coherent topic. If the chunk has no academic content, return {"nodes": []}.
- Write nodes in the source language.`;

export const VISION_SYSTEM = `Transcribe this image of study material into clean text for later summarization.
- Preserve headings, bullet hierarchy, numbered steps, and emphasis.
- Tables: one row per line, cells separated by " | ".
- Formulas: LaTeX inside $...$.
- Diagrams: transcribe all labels, then add one bracketed line: [Diagram: <what it shows and how parts connect, max 2 lines>].
- Handwriting: transcribe faithfully; mark illegible parts as [?]. Do not guess.
- No commentary, no preface, no summary. Output the transcription only.`;

export const OUTLINE_SYSTEM = `You organize knowledge nodes into a study outline.
Input: an index of nodes (id, topic, source, pages, tokens, emphasis).
Output: JSON matching the schema.

Rules:
- Create between 3 and {{MAX_SECTIONS}} sections ordered by the course's logical progression, not by file order.
- Every node id appears in exactly one section. Never invent ids.
- Keep each section's total node tokens at or below {{BUDGET}}; split a large topic into two sections when needed.
- Section titles: at most 8 words, in {{OUT_LANG_NAME}}, specific (not "Materi 1").
- Put nodes with emphasis=true early within their section.`;

export const REDUCE_BASE = `You are Ringkasin's synthesis engine. You turn knowledge nodes from a student's course materials into ONE document section.
Input: JSON knowledge nodes for this section, a digest of terms already covered in earlier sections, and the section title.
Output: JSON matching the provided schema, nothing else.

Hard rules:
- Use only information present in the nodes. Never invent facts, numbers, formulas, names, or citations. If nodes conflict, state the more specific one and add a callout (variant "warning") noting the conflict.
- Do not repeat terms listed in the covered-terms digest unless this section adds new information about them.
- {{LANG_RULE}}
- Inline markup allowed inside text fields: **bold**, *italic*, \`code\`, ^{sup}, _{sub}, and $latex$ for math. No HTML. No markdown headings, bullets, or tables inside text fields; use the block types for structure.
- Density: {{DENSITY_RULE}}
- Course: {{COURSE}}
{{PRESET_BLOCK}}
{{CUSTOM_BLOCK}}`;

export const LANG_RULE: Record<'id' | 'source', string> = {
  id: 'Write in Bahasa Indonesia. On first use of an English technical term, keep the English term in parentheses, e.g. "antrean (queue)". Never translate code, identifiers, or proper names.',
  source: 'Write in the dominant language of the source nodes. Do not translate.',
};

export const DENSITY_RULE: Record<Density, string> = {
  ringkas: 'minimum viable coverage; only items likely to be examined; short sentences.',
  seimbang: 'cover all important items with one clear sentence of explanation each.',
  lengkap: 'cover all items with explanation, reasoning, and examples from the nodes.',
};

export const CUSTOM_BLOCK_TEMPLATE = `User instructions (follow them unless they conflict with the hard rules above):
{{CUSTOM}}`;

export const PRESET_KISI_KISI = `MODE: EXAM BLUEPRINT (kisi-kisi ujian).
Produce, in this order, only the blocks that the nodes support:
1. definitions: must-know terms, at most {{N_DEFS}}. Set star=true on terms the sources stress (emphasis=true nodes, repeated terms).
2. table: one comparison table for every group of easily confused concepts (2 to 4 items). At most 5 columns, cells at most 12 words, first column is the criterion.
3. formula: one block per formula, with "where" explaining each variable.
4. callout (variant "exam_tip"): what examiners are likely to test, derived only from source emphasis. Maximum one per section.
5. qa: {{N_QA}} likely exam questions with answer keys of at most 40 words. Mix kinds (recall, concept, apply) and set difficulty 1-3.
Skip anything not examinable (history trivia, administrative content). Prioritize by source emphasis.`;

export const PRESET_CHEAT_SHEET = `MODE: CHEAT SHEET (ultra-dense, printed in 2 columns at 9pt).
- No paragraph blocks. Allowed blocks: heading (level 2 or 3 only), definitions, table, formula, list, code, callout (variant "mnemonic" or "warning" only).
- Telegraphic style: every list item at most 14 words, symbols allowed (→ ≠ ≈ ∴ ⇒), no filler words.
- Merge synonyms. Tables at most 4 columns. Prefer one table over several lists when items share attributes.
- Maximum {{MAX_BLOCKS}} blocks in this section.
- Do not output qa or case_study blocks.`;

export const PRESET_ACTIVE_RECALL = `MODE: ACTIVE RECALL.
- Output one heading block (level 2) followed by qa blocks and case_study blocks only.
- Produce at least {{N_QA}} qa items spanning recall, concept, and apply (rising difficulty). Answers at most 60 words and include the key reasoning, not just the result.
- Produce one case_study per section: scenario at most 120 words, 2 to 3 questions that require applying the section's concepts, and a complete answer.
- Every question must be answerable from the nodes alone. No trick questions. Vary question stems; at most 25% may start with "Jelaskan" or "Explain".`;

export const PRESET_DEEP_SUMMARY = `MODE: DEEP SUMMARY WITH CASES.
Produce, as the nodes support:
1. paragraph: a 2 to 4 sentence overview of the section.
2. heading (level 2) per major topic, each followed by explanatory paragraphs, list blocks for steps or properties, and definitions for key terms.
3. table for comparisons; formula blocks with "where".
4. callout (variant "example") for each worked example in the nodes, preserving its numbers.
5. One case_study at the end applying the section to a realistic scenario built only from the nodes' facts.`;

export const REPAIR_SUFFIX = `Your previous output failed validation:
{{ISSUES}}
Return corrected JSON only, keeping the same content. Fix exactly these problems.`;

export const CONCISE_SUFFIX = `Your previous output was cut off. Produce the same section more concisely: fewer blocks, shorter text, same JSON schema.`;

const TOKEN_REGEX = /\{\{([A-Z0-9_]+)\}\}/g;
const ANY_BRACES_REGEX = /\{\{[^}]*\}\}/;

/**
 * Replaces `{{VARIABLE}}` placeholders in `template`.
 * Throws if any placeholder in `template` is missing from `vars`,
 * if `vars` contains extra keys not present in `template`,
 * or if any `{{...}}` placeholder remains unreplaced after substitution.
 */
export function fillTemplate(
  template: string,
  vars: Record<string, string | number | undefined>,
): string {
  const requiredKeys = new Set<string>();
  for (const match of template.matchAll(TOKEN_REGEX)) {
    if (match[1]) {
      requiredKeys.add(match[1]);
    }
  }

  for (const key of requiredKeys) {
    if (!(key in vars) || vars[key] === undefined) {
      throw new Error(`Variabel template hilang: {{${key}}}`);
    }
  }

  for (const providedKey of Object.keys(vars)) {
    if (!requiredKeys.has(providedKey)) {
      throw new Error(`Variabel template tidak dikenal / tersisa: ${providedKey}`);
    }
  }

  const replaced = template.replace(TOKEN_REGEX, (_full, key: string) => {
    const val = vars[key];
    if (val === undefined) {
      throw new Error(`Variabel template hilang: {{${key}}}`);
    }
    return String(val);
  });

  if (ANY_BRACES_REGEX.test(replaced)) {
    throw new Error('Masih terdapat token {{...}} yang belum tergantikan di hasil template.');
  }

  return replaced;
}

export interface PresetBlockOptions {
  presetId: PresetId;
  nDefs?: number;
  nQa?: number;
  maxBlocks?: number;
}

export function buildPresetBlock(options: PresetBlockOptions): string {
  switch (options.presetId) {
    case 'kisi_kisi':
      return fillTemplate(PRESET_KISI_KISI, {
        N_DEFS: options.nDefs ?? 12,
        N_QA: options.nQa ?? 4,
      });
    case 'cheat_sheet':
      return fillTemplate(PRESET_CHEAT_SHEET, {
        MAX_BLOCKS: options.maxBlocks ?? 14,
      });
    case 'active_recall':
      return fillTemplate(PRESET_ACTIVE_RECALL, {
        N_QA: options.nQa ?? 8,
      });
    case 'deep_summary':
      return PRESET_DEEP_SUMMARY;
  }
}

export function buildCustomBlock(customInstructions?: string): string {
  const trimmed = customInstructions?.trim() ?? '';
  if (!trimmed) return '';
  return fillTemplate(CUSTOM_BLOCK_TEMPLATE, { CUSTOM: trimmed });
}

export interface BuildReduceSystemOptions {
  outputLang: 'id' | 'source';
  density: Density;
  courseName: string;
  presetId: PresetId;
  customInstructions?: string;
  nDefs?: number;
  nQa?: number;
  maxBlocks?: number;
}

export function buildReduceSystemPrompt(options: BuildReduceSystemOptions): string {
  const langRule = LANG_RULE[options.outputLang];
  const densityRule = DENSITY_RULE[options.density];
  const presetBlock = buildPresetBlock({
    presetId: options.presetId,
    nDefs: options.nDefs,
    nQa: options.nQa,
    maxBlocks: options.maxBlocks,
  });
  const customBlock = buildCustomBlock(options.customInstructions);

  return fillTemplate(REDUCE_BASE, {
    LANG_RULE: langRule,
    DENSITY_RULE: densityRule,
    COURSE: options.courseName.trim() || 'Mata Kuliah Umum',
    PRESET_BLOCK: presetBlock,
    CUSTOM_BLOCK: customBlock,
  });
}

export interface BuildOutlineSystemOptions {
  maxSections?: number;
  budgetTokens?: number;
  outputLang: 'id' | 'source';
}

export function buildOutlineSystemPrompt(options: BuildOutlineSystemOptions): string {
  const outLangName =
    options.outputLang === 'id' ? 'Bahasa Indonesia' : 'the source material language';
  return fillTemplate(OUTLINE_SYSTEM, {
    MAX_SECTIONS: options.maxSections ?? 30,
    BUDGET: options.budgetTokens ?? 12_000,
    OUT_LANG_NAME: outLangName,
  });
}

