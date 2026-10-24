import type { z } from 'zod';
import { Outline, toGeminiJsonSchema } from '../../ast/schema';
import { OUTPUT_CAPS, REDUCE_LIMITS, RETRY, THINKING_CONFIG_BY_PHASE } from '../../config/limits';
import { outlinesRepo } from '../../db/repos';
import type { NodeRecord, OutlineRecord, OutlineSection } from '../../db/types';
import { estimateTokens } from '../../lib/tokens';
import { buildOutlineSystemPrompt, CONCISE_SUFFIX } from '../prompts';
import { ProviderError, type AIProvider, type Part, type Usage } from '../provider';

const OUTLINE_JSON_SCHEMA = toGeminiJsonSchema(Outline);

export interface CompactNodeIndexItem {
  id: string;
  topic: string;
  source: string;
  pages: { from: number; to: number };
  tokens: number;
  emphasis: boolean;
}

export function buildCompactNodeIndex(nodes: readonly NodeRecord[]): CompactNodeIndexItem[] {
  return nodes.map((record) => ({
    id: record.id,
    topic: record.node.topic,
    source: record.sourceId,
    pages: record.node.pages,
    tokens: estimateTokens(JSON.stringify(record.node)),
    emphasis: record.node.emphasis,
  }));
}

export interface ReconcileOutlineResult {
  sections: OutlineSection[];
  warnings: string[];
}

function findNearestSectionIndex(
  sections: { title: string; nodeIds: string[] }[],
  missingNode: NodeRecord,
  missingIdx: number,
  nodeLookup: Map<string, { record: NodeRecord; index: number }>,
): number {
  if (sections.length === 0) return 0;

  let bestSectionIdx = 0;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let sIdx = 0; sIdx < sections.length; sIdx++) {
    const sec = sections[sIdx]!;
    if (sec.nodeIds.length === 0) {
      if (bestScore === Number.POSITIVE_INFINITY) {
        bestSectionIdx = sIdx;
      }
      continue;
    }

    for (const existingId of sec.nodeIds) {
      const existing = nodeLookup.get(existingId);
      if (!existing) continue;

      // Prefer same source + closest page number; break ties by node sequence distance
      const sameSourcePenalty = existing.record.sourceId === missingNode.sourceId ? 0 : 1_000;
      const pageDistance = Math.abs(
        existing.record.node.pages.from - missingNode.node.pages.from,
      );
      const indexDistance = Math.abs(existing.index - missingIdx);
      const score = sameSourcePenalty + pageDistance * 10 + indexDistance;

      if (score < bestScore) {
        bestScore = score;
        bestSectionIdx = sIdx;
      }
    }
  }

  return bestSectionIdx;
}

/**
 * Deterministically validates and repairs a model-produced Outline:
 * 1. Foreign node IDs (not in `validNodes`) are removed and logged in `warnings`.
 * 2. Duplicate node IDs are removed (keeping the first occurrence) and logged in `warnings`.
 * 3. Missing nodes are attached to the nearest section and logged in `warnings`.
 * 4. Empty sections are pruned (with a fallback section if all sections were empty).
 */
export function reconcileOutline(
  rawOutline: z.infer<typeof Outline>,
  validNodes: readonly NodeRecord[],
): ReconcileOutlineResult {
  const warnings: string[] = [];
  const nodeLookup = new Map<string, { record: NodeRecord; index: number }>();
  validNodes.forEach((record, index) => {
    nodeLookup.set(record.id, { record, index });
  });

  const seen = new Set<string>();
  const workingSections: { title: string; nodeIds: string[] }[] = [];

  for (const rawSec of rawOutline.sections) {
    const keptIds: string[] = [];
    for (const id of rawSec.nodeIds) {
      if (!nodeLookup.has(id)) {
        warnings.push(`ID node asing dibuang dari outline: "${id}".`);
        continue;
      }
      if (seen.has(id)) {
        warnings.push(`ID node duplikat dibuang dari seksi "${rawSec.title}": "${id}".`);
        continue;
      }
      seen.add(id);
      keptIds.push(id);
    }
    workingSections.push({
      title: rawSec.title.trim() || 'Bagian Materi',
      nodeIds: keptIds,
    });
  }

  // Keep non-empty sections before attaching missing nodes so we attach to real sections when possible
  let activeSections = workingSections.filter((s) => s.nodeIds.length > 0);
  if (activeSections.length === 0) {
    activeSections = [
      {
        title: workingSections[0]?.title || 'Ringkasan Materi Utama',
        nodeIds: [],
      },
    ];
  }

  validNodes.forEach((node, idx) => {
    if (!seen.has(node.id)) {
      const targetIdx = findNearestSectionIndex(activeSections, node, idx, nodeLookup);
      const targetSec = activeSections[targetIdx]!;
      targetSec.nodeIds.push(node.id);
      seen.add(node.id);
      warnings.push(
        `Node yang hilang "${node.id}" (${node.node.topic}) ditambahkan ke seksi "${targetSec.title}".`,
      );
    }
  });

  const finalSections: OutlineSection[] = activeSections
    .filter((s) => s.nodeIds.length > 0)
    .map((s, idx) => ({
      id: `sec-${idx + 1}`,
      title: s.title.slice(0, 80),
      nodeIds: s.nodeIds,
    }));

  return {
    sections: finalSections,
    warnings,
  };
}

export interface RunOutlineArgs {
  projectId: string;
  nodes: readonly NodeRecord[];
  outputLang: 'id' | 'source';
  model: string;
  provider: AIProvider;
  maxSections?: number;
  budgetTokens?: number;
  signal?: AbortSignal;
}

export interface RunOutlineResult {
  outline: OutlineRecord;
  warnings: string[];
  usage: Usage;
}

export async function runOutlinePhase(args: RunOutlineArgs): Promise<RunOutlineResult> {
  const { projectId, nodes, outputLang, model, provider, signal } = args;

  if (nodes.length === 0) {
    const emptyOutline: OutlineRecord = {
      projectId,
      sections: [],
      updatedAt: Date.now(),
    };
    await outlinesRepo.put(emptyOutline);
    return {
      outline: emptyOutline,
      warnings: [],
      usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0 },
    };
  }

  const indexItems = buildCompactNodeIndex(nodes);
  const system = buildOutlineSystemPrompt({
    maxSections: args.maxSections ?? 30,
    budgetTokens: args.budgetTokens ?? REDUCE_LIMITS.maxInputTokens,
    outputLang,
  });

  let truncationRetries = 0;
  let maxOutputTokens: number = OUTPUT_CAPS.effectiveMaxOutputTokens.outline;
  let responseData: z.infer<typeof Outline>;
  const totalUsage: Usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, thoughtsTokens: 0 };

  while (true) {
    const parts: Part[] = [{ kind: 'text', text: JSON.stringify(indexItems) }];
    if (truncationRetries > 0) {
      parts.push({ kind: 'text', text: CONCISE_SUFFIX });
    }

    try {
      const response = await provider.generateStructured({
        model,
        system,
        parts,
        schema: Outline,
        jsonSchema: OUTLINE_JSON_SCHEMA,
        maxOutputTokens,
        temperature: 0.2,
        thinkingConfig: THINKING_CONFIG_BY_PHASE.outline,
        signal,
      });
      responseData = response.data;
      totalUsage.inputTokens += response.usage.inputTokens;
      totalUsage.outputTokens += response.usage.outputTokens;
      totalUsage.cachedTokens += response.usage.cachedTokens;
      totalUsage.thoughtsTokens =
        (totalUsage.thoughtsTokens ?? 0) + (response.usage.thoughtsTokens ?? 0);
      break;
    } catch (err: unknown) {
      if (err instanceof ProviderError && err.kind === 'truncated') {
        if (truncationRetries < RETRY.maxTruncationRetries) {
          truncationRetries += 1;
          maxOutputTokens = Math.round(maxOutputTokens * OUTPUT_CAPS.truncationRetryFactor);
          continue;
        }
      }
      throw err;
    }
  }

  const reconciled = reconcileOutline(responseData, nodes);
  const outlineRecord: OutlineRecord = {
    projectId,
    sections: reconciled.sections,
    updatedAt: Date.now(),
  };

  await outlinesRepo.put(outlineRecord);

  return {
    outline: outlineRecord,
    warnings: reconciled.warnings,
    usage: totalUsage,
  };
}

