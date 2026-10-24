import { db } from '../db';
import type { ProjectRecord } from '../types';
import { createBaseRepo } from './base';

const base = createBaseRepo(db.projects);

export const projectsRepo = {
  ...base,
  async listRecent(): Promise<ProjectRecord[]> {
    return db.projects.orderBy('updatedAt').reverse().toArray();
  },
  async touch(id: string): Promise<void> {
    await db.projects.update(id, { updatedAt: Date.now() });
  },
  /** Deletes a project and everything that belongs to it in one transaction. */
  async deleteCascade(id: string): Promise<void> {
    await db.transaction(
      'rw',
      [
        db.projects,
        db.sources,
        db.pages,
        db.chunks,
        db.nodes,
        db.outlines,
        db.sections,
        db.tasks,
        db.usage,
        db.caches,
      ],
      async () => {
        await db.projects.delete(id);
        await db.sources.where('projectId').equals(id).delete();
        await db.pages.where('projectId').equals(id).delete();
        await db.chunks.where('projectId').equals(id).delete();
        await db.nodes.where('projectId').equals(id).delete();
        await db.outlines.delete(id);
        await db.sections.where('projectId').equals(id).delete();
        await db.tasks.where('projectId').equals(id).delete();
        await db.usage.where('projectId').equals(id).delete();
        await db.caches.where('projectId').equals(id).delete();
      },
    );
  },
};
