import { db } from '../db';
import type { ChunkRecord } from '../types';
import { createBaseRepo } from './base';

const base = createBaseRepo(db.chunks);

export const chunksRepo = {
  ...base,
  async listByProject(projectId: string): Promise<ChunkRecord[]> {
    return db.chunks.where('projectId').equals(projectId).toArray();
  },
  async listBySource(sourceId: string): Promise<ChunkRecord[]> {
    return db.chunks.where('sourceId').equals(sourceId).sortBy('pageStart');
  },
  async findByHash(hash: string): Promise<ChunkRecord | undefined> {
    return db.chunks.where('hash').equals(hash).first();
  },
  /** Replaces all chunks of a source atomically (used after re-cleaning). */
  async replaceForSource(sourceId: string, chunks: ChunkRecord[]): Promise<void> {
    await db.transaction('rw', db.chunks, async () => {
      await db.chunks.where('sourceId').equals(sourceId).delete();
      await db.chunks.bulkPut(chunks);
    });
  },
};
