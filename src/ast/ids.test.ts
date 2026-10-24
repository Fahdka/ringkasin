import { describe, expect, it } from 'vitest';
import { addIds } from './ids';
import { SectionOutput, toGeminiJsonSchema, GEMINI_SUPPORTED_KEYWORDS } from './schema';
import { KnowledgeNode, MapOutput, Outline } from './schema';

describe('addIds', () => {
  it('adds unique ids to the section and each block, preserving content', () => {
    const input = SectionOutput.parse({
      title: 'Bab 1',
      blocks: [
        { type: 'paragraph', text: 'a' },
        { type: 'paragraph', text: 'b' },
        { type: 'list', ordered: false, items: ['x'] },
      ],
    });
    const stored = addIds(input);
    expect(stored.title).toBe('Bab 1');
    expect(stored.blocks).toHaveLength(3);
    const ids = [stored.id, ...stored.blocks.map((b) => b.id)];
    expect(new Set(ids).size).toBe(4);
    for (const id of ids) expect(id.length).toBeGreaterThan(5);
    expect(stored.blocks[2]).toMatchObject({ type: 'list', items: ['x'] });
  });
  it('generates different ids on each call', () => {
    const input = SectionOutput.parse({ title: 'T', blocks: [{ type: 'paragraph', text: 'a' }] });
    expect(addIds(input).id).not.toBe(addIds(input).id);
  });
});

function collectKeywords(node: unknown, found: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) collectKeywords(item, found);
    return;
  }
  if (typeof node !== 'object' || node === null) return;
  const obj = node as Record<string, unknown>;
  for (const [key, value] of Object.entries(obj)) {
    if (key === 'properties' || key === '$defs') {
      for (const sub of Object.values(value as Record<string, unknown>))
        collectKeywords(sub, found);
    } else {
      found.add(key);
      collectKeywords(value, found);
    }
  }
}

describe('toGeminiJsonSchema', () => {
  const schemas = { SectionOutput, MapOutput, Outline, KnowledgeNode };
  const forbidden = [
    '$schema',
    'const',
    'minLength',
    'maxLength',
    'pattern',
    'default',
    'exclusiveMinimum',
    'exclusiveMaximum',
    'propertyNames',
    'allOf',
    'not',
    'multipleOf',
    'uniqueItems',
  ];

  it.each(Object.entries(schemas))(
    '%s only uses keywords documented as supported',
    (_n, schema) => {
      const found = new Set<string>();
      collectKeywords(toGeminiJsonSchema(schema), found);
      for (const keyword of found) expect(GEMINI_SUPPORTED_KEYWORDS.has(keyword)).toBe(true);
      for (const keyword of forbidden) expect(found.has(keyword)).toBe(false);
    },
  );

  it('rewrites const as a single-value enum', () => {
    const json = JSON.stringify(toGeminiJsonSchema(SectionOutput));
    expect(json).toContain('"enum":["heading"]');
    expect(json).toContain('"enum":[2]');
  });

  it('keeps structure: required fields, array bounds, and closed objects', () => {
    const schema = toGeminiJsonSchema(Outline) as {
      type: string;
      required: string[];
      additionalProperties: boolean;
      properties: { sections: { minItems: number; maxItems: number } };
    };
    expect(schema.type).toBe('object');
    expect(schema.required).toEqual(['sections']);
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.sections.minItems).toBe(1);
    expect(schema.properties.sections.maxItems).toBe(30);
  });

  it('does not strip a property that is merely named like a keyword', () => {
    const schema = toGeminiJsonSchema(KnowledgeNode) as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties)).toContain('examples');
    expect(Object.keys(schema.properties)).toContain('pages');
  });

  it('keeps the table block, whose refine has no JSON Schema form', () => {
    const json = JSON.stringify(toGeminiJsonSchema(SectionOutput));
    expect(json).toContain('"headers"');
    expect(json).toContain('"rows"');
  });
});
