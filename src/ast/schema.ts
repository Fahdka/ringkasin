import { z } from 'zod';

const t = (max: number) => z.string().trim().min(1).max(max);

export const HeadingBlock = z.strictObject({
  type: z.literal('heading'),
  level: z.union([z.literal(2), z.literal(3)]),
  text: t(120),
});
export const ParagraphBlock = z.strictObject({ type: z.literal('paragraph'), text: t(900) });
export const ListBlock = z.strictObject({
  type: z.literal('list'),
  ordered: z.boolean(),
  items: z.array(t(300)).min(1).max(30),
});
export const DefinitionsBlock = z.strictObject({
  type: z.literal('definitions'),
  items: z
    .array(z.strictObject({ term: t(80), definition: t(400), star: z.boolean().optional() }))
    .min(1)
    .max(40),
});
export const TableBlock = z
  .strictObject({
    type: z.literal('table'),
    caption: t(120).optional(),
    headers: z.array(t(60)).min(2).max(6),
    rows: z
      .array(z.array(t(200)).min(2).max(6))
      .min(1)
      .max(25),
  })
  .refine((b) => b.rows.every((r) => r.length === b.headers.length), {
    message: 'every row must have exactly as many cells as headers',
  });
export const CalloutBlock = z.strictObject({
  type: z.literal('callout'),
  variant: z.enum(['info', 'warning', 'exam_tip', 'mnemonic', 'example']),
  title: t(60).optional(),
  text: t(600),
});
export const FormulaBlock = z.strictObject({
  type: z.literal('formula'),
  latex: t(300),
  label: t(80).optional(),
  where: t(300).optional(),
});
export const CodeBlock = z.strictObject({
  type: z.literal('code'),
  language: t(20).optional(),
  code: z.string().min(1).max(1500),
});
export const QABlock = z.strictObject({
  type: z.literal('qa'),
  items: z
    .array(
      z.strictObject({
        q: t(300),
        a: t(600),
        kind: z.enum(['recall', 'concept', 'apply', 'case']),
        difficulty: z.union([z.literal(1), z.literal(2), z.literal(3)]),
      }),
    )
    .min(1)
    .max(15),
});
export const CaseStudyBlock = z.strictObject({
  type: z.literal('case_study'),
  title: t(100),
  scenario: t(900),
  questions: z.array(t(300)).min(1).max(5),
  answer: t(900),
});

export const Block = z.discriminatedUnion('type', [
  HeadingBlock,
  ParagraphBlock,
  ListBlock,
  DefinitionsBlock,
  TableBlock,
  CalloutBlock,
  FormulaBlock,
  CodeBlock,
  QABlock,
  CaseStudyBlock,
]);
export type Block = z.infer<typeof Block>;

export const SectionOutput = z.strictObject({
  title: t(80),
  blocks: z.array(Block).min(1).max(60),
});
export type SectionOutput = z.infer<typeof SectionOutput>;

export type StoredBlock = Block & { id: string };
export interface StoredSection {
  id: string;
  title: string;
  blocks: StoredBlock[];
}
export interface StudyDocument {
  schemaVersion: 1;
  title: string;
  courseName: string;
  outputLang: 'id' | 'source';
  sections: StoredSection[];
}

export const KnowledgeNode = z.strictObject({
  topic: t(100),
  summary: t(400),
  keyPoints: z.array(t(200)).max(25),
  definitions: z.array(z.strictObject({ term: t(80), definition: t(300) })).max(20),
  formulas: z.array(z.strictObject({ latex: t(300), meaning: t(200) })).max(15),
  examples: z.array(t(300)).max(8),
  comparisons: z
    .array(z.strictObject({ items: z.array(t(80)).min(2).max(5), differences: t(400) }))
    .max(8),
  emphasis: z.boolean(),
  pages: z.strictObject({ from: z.number().int().min(1), to: z.number().int().min(1) }),
});
export const MapOutput = z.strictObject({ nodes: z.array(KnowledgeNode).max(12) });

export const Outline = z.strictObject({
  sections: z
    .array(z.strictObject({ title: t(80), nodeIds: z.array(z.string()).min(1) }))
    .min(1)
    .max(30),
});

/*
 * toGeminiJsonSchema
 *
 * Verified 2026-10-24 against the installed `@google/genai` 2.31.0 type definitions
 * (`GenerationConfig.responseJsonSchema` doc comment in dist/genai.d.ts, which mirrors the
 * official structured-output documentation). Only these keywords are supported:
 *   $id $defs $ref $anchor type format title description enum (strings and numbers)
 *   items prefixItems minItems maxItems minimum maximum anyOf oneOf (same as anyOf)
 *   properties additionalProperties required, plus the non-standard propertyOrdering.
 * Everything else is outside the documented set and is stripped here: `$schema`, `const`
 * (rewritten as a single-value `enum`), `minLength`, `maxLength`, `pattern`, `default`,
 * `exclusiveMinimum`, `exclusiveMaximum`, `propertyNames`, `allOf`, `not`, and so on.
 * Stripped string-length limits are still enforced afterwards by Zod and the repair loop.
 * The ai.google.dev structured-output page is rendered client-side and could not be read
 * programmatically, so the SDK type definitions are the verified source.
 */
export const GEMINI_SUPPORTED_KEYWORDS: ReadonlySet<string> = new Set([
  '$id',
  '$defs',
  '$ref',
  '$anchor',
  'type',
  'format',
  'title',
  'description',
  'enum',
  'items',
  'prefixItems',
  'minItems',
  'maxItems',
  'minimum',
  'maximum',
  'anyOf',
  'oneOf',
  'properties',
  'additionalProperties',
  'required',
  'propertyOrdering',
]);

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function mapValues(value: unknown, fn: (node: unknown) => unknown): unknown {
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, node]) => [key, fn(node)]));
}

function sanitize(node: unknown): unknown {
  if (!isObject(node)) return node;
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'const') {
      if (!('enum' in node)) out['enum'] = [value];
      continue;
    }
    if (!GEMINI_SUPPORTED_KEYWORDS.has(key)) continue;
    if (key === 'properties' || key === '$defs') {
      out[key] = mapValues(value, sanitize);
    } else if (key === 'items' || key === 'additionalProperties') {
      out[key] = sanitize(value);
    } else if (key === 'prefixItems' || key === 'anyOf' || key === 'oneOf') {
      out[key] = Array.isArray(value) ? value.map(sanitize) : value;
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function toGeminiJsonSchema(schema: z.ZodType): object {
  const raw = z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' });
  return sanitize(raw) as object;
}
