import { redactApiKey } from '../../ai/provider';
import { db, recoverCrashedTasks } from '../db';
import type { TaskPhase, TaskRecord, TaskStatus } from '../types';
import { createBaseRepo } from './base';

const base = createBaseRepo(db.tasks);

export { recoverCrashedTasks };

export const tasksRepo = {
  ...base,
  async listByProject(projectId: string): Promise<TaskRecord[]> {
    return db.tasks.where('projectId').equals(projectId).toArray();
  },
  async listByPhaseStatus(
    projectId: string,
    phase: TaskPhase,
    status: TaskStatus,
  ): Promise<TaskRecord[]> {
    return db.tasks.where('[projectId+phase+status]').equals([projectId, phase, status]).toArray();
  },
  /** Persists a state transition; `error` is redacted and stored only for the `error` status. */
  async setStatus(id: string, status: TaskStatus, error?: string, label?: string): Promise<void> {
    await db.transaction('rw', db.tasks, async () => {
      const task = await db.tasks.get(id);
      if (!task) throw new Error(`Task tidak ditemukan: ${id}`);
      const next: TaskRecord = { ...task, status, updatedAt: Date.now() };
      if (label !== undefined) next.label = label;
      if (status === 'running') next.attempts = task.attempts + 1;
      if (status === 'error' && error !== undefined) {
        next.error = redactApiKey(error);
      } else {
        delete next.error;
      }
      if (status === 'done' || status === 'skipped' || status === 'pending') {
        delete next.retryUntil;
        if (status === 'done' || status === 'skipped') {
          delete next.lastErrorKind;
          delete next.lastErrorStatus;
          delete next.lastErrorMessage;
        }
      }
      await db.tasks.put(next);
    });
  },
  /** Records a transient retry attempt with redacted reason and wait countdown. */
  async recordRetry(
    id: string,
    info: {
      attempt: number;
      waitMs: number;
      kind: string;
      status?: number;
      message: string;
    },
  ): Promise<void> {
    await db.transaction('rw', db.tasks, async () => {
      const task = await db.tasks.get(id);
      if (!task) return;
      const next: TaskRecord = {
        ...task,
        attempts: Math.max(task.attempts, info.attempt + 1),
        lastErrorKind: info.kind,
        ...(info.status !== undefined ? { lastErrorStatus: info.status } : {}),
        lastErrorMessage: redactApiKey(info.message),
        retryUntil: Date.now() + info.waitMs,
        updatedAt: Date.now(),
      };
      await db.tasks.put(next);
    });
  },
};
