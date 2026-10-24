import { db } from '../db';
import type { NodeRecord } from '../types';
import { createBaseRepo } from './base';

const base = createBaseRepo(db.nodes);

export const nodesRepo = {
  ...base,
  async listByProject(projectId: string): Promise<NodeRecord[]> {
    return db.nodes.where('projectId').equals(projectId).toArray();
  },
  async listByChunkHash(chunkHash: string): Promise<NodeRecord[]> {
    return db.nodes.where('chunkHash').equals(chunkHash).toArray();
  },
  /** Map cache lookup: nodes already produced for this chunk hash, prompt version, and model. */
  async findCached(chunkHash: string, promptVersion: string, model: string): Promise<NodeRecord[]> {
    return db.nodes
      .where('[chunkHash+promptVersion+model]')
      .equals([chunkHash, promptVersion, model])
      .toArray();
  },
};
