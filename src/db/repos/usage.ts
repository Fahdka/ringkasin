import { db } from '../db';
import type { TaskPhase, UsageRecord } from '../types';
import { createBaseRepo } from './base';

const base = createBaseRepo(db.usage);

export interface UsageTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  thoughtsTokens: number;
  ms: number;
}

const emptyTotals = (): UsageTotals => ({
  calls: 0,
  inputTokens: 0,
  outputTokens: 0,
  cachedTokens: 0,
  thoughtsTokens: 0,
  ms: 0,
});

export const usageRepo = {
  ...base,
  /** Ledger append: one row per API call. */
  async append(record: UsageRecord): Promise<void> {
    await db.usage.put(record);
  },
  async listByProject(projectId: string): Promise<UsageRecord[]> {
    return db.usage.where('projectId').equals(projectId).sortBy('at');
  },
  async totalsByPhase(projectId: string): Promise<Record<TaskPhase, UsageTotals>> {
    const totals: Record<TaskPhase, UsageTotals> = {
      vision: emptyTotals(),
      map: emptyTotals(),
      outline: emptyTotals(),
      reduce: emptyTotals(),
    };
    await db.usage
      .where('projectId')
      .equals(projectId)
      .each((row) => {
        const t = totals[row.phase];
        t.calls += 1;
        t.inputTokens += row.inputTokens;
        t.outputTokens += row.outputTokens;
        t.cachedTokens += row.cachedTokens;
        t.thoughtsTokens += row.thoughtsTokens ?? 0;
        t.ms += row.ms;
      });
    return totals;
  },
};
