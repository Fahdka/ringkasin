import { db } from '../db';
import type { SectionRecord } from '../types';
import { createBaseRepo } from './base';

const base = createBaseRepo(db.sections);

export const sectionsRepo = {
  ...base,
  async listByProject(projectId: string): Promise<SectionRecord[]> {
    return db.sections.where('projectId').equals(projectId).sortBy('order');
  },
  /** Rewrites the order of the given sections in one transaction. */
  async reorder(orderedIds: string[]): Promise<void> {
    await db.transaction('rw', db.sections, async () => {
      const now = Date.now();
      await Promise.all(
        orderedIds.map((id, order) => db.sections.update(id, { order, updatedAt: now })),
      );
    });
  },
};
