import { db } from '../db';
import type { OutlineRecord } from '../types';
import { createBaseRepo } from './base';

const base = createBaseRepo(db.outlines);

export const outlinesRepo = {
  ...base,
  /** One outline per project; the primary key is the project id. */
  getForProject(projectId: string): Promise<OutlineRecord | undefined> {
    return db.outlines.get(projectId);
  },
};
