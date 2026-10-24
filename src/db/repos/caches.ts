import { db } from '../db';
import type { CacheRecord } from '../types';
import { createBaseRepo } from './base';

const base = createBaseRepo(db.caches);

export const cachesRepo = {
  ...base,
  /** Returns a cache only while it is still valid; expired entries read as missing. */
  async getValid(name: string, now: number = Date.now()): Promise<CacheRecord | undefined> {
    const record = await db.caches.get(name);
    return record && record.expiresAt > now ? record : undefined;
  },
  async findForProject(
    projectId: string,
    model: string,
    prefixHash: string,
    now: number = Date.now(),
  ) {
    const rows = await db.caches.where('projectId').equals(projectId).toArray();
    return rows.find((r) => r.model === model && r.prefixHash === prefixHash && r.expiresAt > now);
  },
  async deleteExpired(now: number = Date.now()): Promise<number> {
    return db.caches.where('expiresAt').belowOrEqual(now).delete();
  },
};
