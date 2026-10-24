import { db } from '../db';
import type { SourceRecord } from '../types';
import { createBaseRepo } from './base';

const base = createBaseRepo(db.sources);

export const sourcesRepo = {
  ...base,
  async listByProject(projectId: string): Promise<SourceRecord[]> {
    return db.sources.where('projectId').equals(projectId).sortBy('order');
  },
  async setEnabled(id: string, enabled: boolean): Promise<void> {
    await db.sources.update(id, { enabled });
  },
  /** Deletes a source with its pages, chunks, and nodes. */
  async deleteCascade(id: string): Promise<void> {
    await db.transaction('rw', [db.sources, db.pages, db.chunks, db.nodes], async () => {
      await db.sources.delete(id);
      await db.pages.where('sourceId').equals(id).delete();
      await db.chunks.where('sourceId').equals(id).delete();
      await db.nodes.where('sourceId').equals(id).delete();
    });
  },
};
