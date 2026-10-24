import { newId } from '../../ast/ids';
import { SectionOutput, toGeminiJsonSchema, type StoredBlock } from '../../ast/schema';
import { OUTPUT_CAPS, RETRY, THINKING_CONFIG_BY_PHASE } from '../../config/limits';
import { getPreset, type Density, type PresetId } from '../../config/presets';
import { sectionsRepo } from '../../db/repos';
import type { NodeRecord, OutlineSection, SectionRecord } from '../../db/types';
import {
  evictCacheHandle,
  isCacheMissingOrExpiredError,
  resolveOrCreateExplicitCache,
} from '../cache';
import {
  buildReduceSystemPrompt,
  CONCISE_SUFFIX,
  fillTemplate,
  REPAIR_SUFFIX,
} from '../prompts';
import { ProviderError, type AIProvider, type Part, type Usage } from '../provider';

const SECTION_JSON_SCHEMA = toGeminiJsonSchema(SectionOutput);

/**
 * Extracts defined terms from previously completed sections (or earlier section nodes)
 * to populate the covered-terms digest.
 */
export function extractCoveredTermsFromSections(
  earlierSections: readonly SectionRecord[],
): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];

  for (const sec of earlierSections) {
    for (const block of sec.blocks) {
      if (block.type === 'definitions') {
        for (const item of block.items) {
          const normalized = item.term.trim().toLowerCase();
          if (normalized && !seen.has(normalized)) {
            seen.add(normalized);
            terms.push(item.term.trim());
          }
        }
      }
    }
  }

  return terms;
}

export function extractCoveredTermsFromNodes(earlierNodes: readonly NodeRecord[]): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];

  for (const record of earlierNodes) {
    for (const def of record.node.definitions) {
      const normalized = def.term.trim().toLowerCase();
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        terms.push(def.term.trim());
      }
    }
  }

  return terms;
}

export interface RunReduceSectionArgs {
  projectId: string;
  outlineSection: OutlineSection;
  order: number;
  sectionNodes: readonly NodeRecord[];
  coveredTerms: readonly string[];
  courseName: string;
  presetId: PresetId;
  density: Density;
  outputLang: 'id' | 'source';
  customInstructions?: string;
  model: string;
  provider: AIProvider;
  signal?: AbortSignal;
  onCallCompleted?: (usage: Usage, ms: number) => Promise<void> | void;
}

export interface RunReduceSectionResult {
  section: SectionRecord;
  usage: Usage;
  repairCount: number;
  truncationRetried: boolean;
}

/**
 * Synthesizes one document section from its assigned `KnowledgeNode`s:
 * - Stable prefix (`system` + serialized section nodes) comes first; volatile instructions
 *   (covered terms digest + section title + repair/concise suffix) come last.
 * - Up to 2 repair attempts (`REPAIR_SUFFIX` with first 5 Zod issues) on `invalid_output`.
 * - Up to 1 truncation retry (`CONCISE_SUFFIX` with 1.5x output cap) on `truncated`.
 * - Persists the validated `SectionRecord` to Dexie (`sectionsRepo`) immediately.
 */
export async function runReduceForSection(
  args: RunReduceSectionArgs,
): Promise<RunReduceSectionResult> {
  const presetMeta = getPreset(args.presetId);
  const system = buildReduceSystemPrompt({
    outputLang: args.outputLang,
    density: args.density,
    courseName: args.courseName,
    presetId: args.presetId,
    customInstructions: args.customInstructions,
    maxBlocks: presetMeta.defaultBlocksCap,
  });

  // Stable prefix part: section nodes (sorted deterministically by node id)
  const sortedNodes = [...args.sectionNodes].sort((a, b) => a.id.localeCompare(b.id));
  const stableParts: Part[] = [
    {
      kind: 'text',
      text: `SECTION_KNOWLEDGE_NODES_JSON:\n${JSON.stringify(
        sortedNodes.map((n) => ({
          id: n.id,
          ...n.node,
        })),
      )}`,
    },
  ];

  // Volatile part: covered terms digest from earlier sections + target section title
  const digestText =
    args.coveredTerms.length > 0 ? args.coveredTerms.join(', ') : '(none)';
  const volatilePart: Part = {
    kind: 'text',
    text: `COVERED_TERMS_DIGEST: ${digestText}\nSECTION_TITLE: ${args.outlineSection.title}`,
  };

  let cacheName = await resolveOrCreateExplicitCache({
    provider: args.provider,
    projectId: args.projectId,
    model: args.model,
    system,
    stableParts,
  });

  let repairAttempts = 0;
  let truncationRetries = 0;
  let maxOutputTokens: number = OUTPUT_CAPS.effectiveMaxOutputTokens.reduce;
  const suffixParts: Part[] = [];
  const totalUsage: Usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, thoughtsTokens: 0 };

  while (true) {
    const requestParts: Part[] = [...stableParts, volatilePart, ...suffixParts];
    const startMs = Date.now();

    try {
      const response = await args.provider.generateStructured({
        model: args.model,
        system,
        parts: requestParts,
        schema: SectionOutput,
        jsonSchema: SECTION_JSON_SCHEMA,
        maxOutputTokens,
        temperature: 0.2,
        thinkingConfig: THINKING_CONFIG_BY_PHASE.reduce,
        signal: args.signal,
        cacheName,
      });

      const elapsed = Date.now() - startMs;
      totalUsage.inputTokens += response.usage.inputTokens;
      totalUsage.outputTokens += response.usage.outputTokens;
      totalUsage.cachedTokens += response.usage.cachedTokens;
      totalUsage.thoughtsTokens =
        (totalUsage.thoughtsTokens ?? 0) + (response.usage.thoughtsTokens ?? 0);
      await args.onCallCompleted?.(response.usage, elapsed);

      const blocks: StoredBlock[] = response.data.blocks.map((b) => ({
        ...b,
        id: newId(),
      }));

      const sectionRecord: SectionRecord = {
        id: args.outlineSection.id,
        projectId: args.projectId,
        order: args.order,
        title: response.data.title,
        blocks,
        updatedAt: Date.now(),
      };

      // Write immediately to Dexie upon validation (AGENTS.md section 2 non-negotiable #4)
      await sectionsRepo.put(sectionRecord);

      return {
        section: sectionRecord,
        usage: totalUsage,
        repairCount: repairAttempts,
        truncationRetried: truncationRetries > 0,
      };
    } catch (err: unknown) {
      // If explicit cache expired or is missing on the server, evict and retry once uncached
      if (cacheName && isCacheMissingOrExpiredError(err)) {
        await evictCacheHandle(cacheName, args.provider);
        cacheName = undefined;
        continue;
      }

      if (err instanceof ProviderError && err.kind === 'invalid_output') {
        if (repairAttempts < RETRY.maxRepairAttempts) {
          repairAttempts += 1;
          const issuesText = err.message.trim() || '- <root>: Output JSON tidak sesuai skema.';
          const repairPrompt = fillTemplate(REPAIR_SUFFIX, { ISSUES: issuesText });
          // Replace or append the repair suffix as the final part
          suffixParts.length = 0;
          if (truncationRetries > 0) {
            suffixParts.push({ kind: 'text', text: CONCISE_SUFFIX });
          }
          suffixParts.push({ kind: 'text', text: repairPrompt });
          continue;
        }
        throw err;
      }

      if (err instanceof ProviderError && err.kind === 'truncated') {
        if (truncationRetries < RETRY.maxTruncationRetries) {
          truncationRetries += 1;
          maxOutputTokens = Math.round(maxOutputTokens * OUTPUT_CAPS.truncationRetryFactor);
          suffixParts.length = 0;
          suffixParts.push({ kind: 'text', text: CONCISE_SUFFIX });
          continue;
        }
        throw err;
      }

      throw err;
    }
  }
}

