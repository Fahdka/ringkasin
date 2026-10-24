import { db } from '../db';
import type { PageRecord } from '../types';
import { createBaseRepo } from './base';

const base = createBaseRepo(db.pages);

export const pagesRepo = {
  ...base,
  async listBySource(sourceId: string): Promise<PageRecord[]> {
    return db.pages.where('sourceId').equals(sourceId).sortBy('index');
  },
  async setEnabled(id: string, enabled: boolean): Promise<void> {
    await db.pages.update(id, { enabled });
  },
  async markVision(id: string, visionMarked: boolean): Promise<void> {
    await db.pages.update(id, { visionMarked });
  },
  async setVisionText(id: string, visionText: string): Promise<void> {
    await db.pages.update(id, { visionText });
  },
  /** Replaces all pages of a source atomically (used when re-parsing). */
  async replaceForSource(sourceId: string, pages: PageRecord[]): Promise<void> {
    await db.transaction('rw', db.pages, async () => {
      await db.pages.where('sourceId').equals(sourceId).delete();
      await db.pages.bulkPut(pages);
    });
  },
};
