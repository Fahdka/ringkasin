import { MapOutput, toGeminiJsonSchema } from '../../ast/schema';
import { OUTPUT_CAPS, RETRY, THINKING_CONFIG_BY_PHASE } from '../../config/limits';
import { nodesRepo } from '../../db/repos';
import type { ChunkRecord, NodeRecord } from '../../db/types';
import { CONCISE_SUFFIX, MAP_SYSTEM, PROMPT_VERSION } from '../prompts';
import { ProviderError, type AIProvider, type Part, type Usage } from '../provider';

const MAP_JSON_SCHEMA = toGeminiJsonSchema(MapOutput);

export function buildNodeId(projectId: string, chunkHash: string, index: number): string {
  return `${projectId}:${chunkHash.slice(0, 12)}-${index}`;
}

function parseNodeIndex(id: string): number {
  const match = id.match(/-(\d+)$/);
  return match?.[1] ? parseInt(match[1], 10) : 0;
}

export interface MapChunkTaskArgs {
  chunk: ChunkRecord;
  model: string;
  provider: AIProvider;
  promptVersion?: string;
  signal?: AbortSignal;
}

export interface MapChunkTaskResult {
  nodes: NodeRecord[];
  cacheHit: boolean;
  usage: Usage;
}

/**
 * Runs the Map phase for a single chunk.
 * Cache key: `chunk.hash + promptVersion + model`.
 * On a cache hit, skips the API call completely and ensures `NodeRecord`s exist
 * under the current `projectId` with project-scoped IDs (`${projectId}:${hash12}-${idx}`)
 * so two projects sharing identical chunks never overwrite each other.
 */
export async function runMapForChunk(args: MapChunkTaskArgs): Promise<MapChunkTaskResult> {
  const { chunk, model, provider, signal } = args;
  const promptVersion = args.promptVersion ?? PROMPT_VERSION;

  const cached = await nodesRepo.findCached(chunk.hash, promptVersion, model);
  if (cached.length > 0) {
    const ownRecords = cached
      .filter((r) => r.projectId === chunk.projectId)
      .sort((a, b) => parseNodeIndex(a.id) - parseNodeIndex(b.id));

    if (ownRecords.length > 0) {
      return {
        nodes: ownRecords,
        cacheHit: true,
        usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0 },
      };
    }

    // Cached by another project: clone into current project with project-scoped IDs
    const donorProjectId = cached[0]!.projectId;
    const donorRecords = cached
      .filter((r) => r.projectId === donorProjectId)
      .sort((a, b) => parseNodeIndex(a.id) - parseNodeIndex(b.id));

    const now = Date.now();
    const cloned: NodeRecord[] = donorRecords.map((donor, idx) => ({
      id: buildNodeId(chunk.projectId, chunk.hash, idx),
      projectId: chunk.projectId,
      sourceId: chunk.sourceId,
      chunkHash: chunk.hash,
      promptVersion,
      model,
      node: donor.node,
      createdAt: now,
    }));

    await nodesRepo.bulkPut(cloned);
    return {
      nodes: cloned,
      cacheHit: true,
      usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0 },
    };
  }

  let truncationRetries = 0;
  let maxOutputTokens: number = OUTPUT_CAPS.effectiveMaxOutputTokens.map;
  const totalUsage: Usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, thoughtsTokens: 0 };

  while (true) {
    const parts: Part[] = [{ kind: 'text', text: chunk.text }];
    if (truncationRetries > 0) {
      parts.push({ kind: 'text', text: CONCISE_SUFFIX });
    }

    try {
      const response = await provider.generateStructured({
        model,
        system: MAP_SYSTEM,
        parts,
        schema: MapOutput,
        jsonSchema: MAP_JSON_SCHEMA,
        maxOutputTokens,
        temperature: 0.1,
        thinkingConfig: THINKING_CONFIG_BY_PHASE.map,
        signal,
      });

      totalUsage.inputTokens += response.usage.inputTokens;
      totalUsage.outputTokens += response.usage.outputTokens;
      totalUsage.cachedTokens += response.usage.cachedTokens;
      totalUsage.thoughtsTokens =
        (totalUsage.thoughtsTokens ?? 0) + (response.usage.thoughtsTokens ?? 0);

      const now = Date.now();
      const records: NodeRecord[] = response.data.nodes.map((node, idx) => ({
        id: buildNodeId(chunk.projectId, chunk.hash, idx),
        projectId: chunk.projectId,
        sourceId: chunk.sourceId,
        chunkHash: chunk.hash,
        promptVersion,
        model,
        node,
        createdAt: now,
      }));

      if (records.length > 0) {
        await nodesRepo.bulkPut(records);
      }

      return {
        nodes: records,
        cacheHit: false,
        usage: totalUsage,
      };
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
}

