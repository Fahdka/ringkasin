import {
  redactApiKey,
  sanitizeDiagnostics,
  type TaskDiagnostics,
} from '../../ai/provider';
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
  /** Persists a state transition; `error` and `diagnostics` are redacted and stored only for the `error` status. */
  async setStatus(
    id: string,
    status: TaskStatus,
    error?: string,
    label?: string,
    diagnostics?: TaskDiagnostics,
  ): Promise<void> {
    await db.transaction('rw', db.tasks, async () => {
      const task = await db.tasks.get(id);
      if (!task) throw new Error(`Task tidak ditemukan: ${id}`);
      const next: TaskRecord = { ...task, status, updatedAt: Date.now() };
      if (label !== undefined) next.label = label;
      if (status === 'running') {
        next.attempts = task.attempts + 1;
      } else if (status === 'pending') {
        next.attempts = 0;
      }
      if (status === 'error' && error !== undefined) {
        next.error = redactApiKey(error);
      } else {
        delete next.error;
      }
      if (status === 'error' && diagnostics !== undefined) {
        next.diagnostics = sanitizeDiagnostics(diagnostics);
      } else if (status !== 'error') {
        delete next.diagnostics;
      }
      if (status === 'done' || status === 'skipped' || status === 'pending') {
        delete next.retryUntil;
        delete next.lastErrorKind;
        delete next.lastErrorStatus;
        delete next.lastErrorMessage;
      }
      await db.tasks.put(next);
    });
  },
  /** Resets all tasks in a phase for a project back to `pending` with `attempts = 0`. */
  async resetPhaseTasks(projectId: string, phase: TaskPhase): Promise<number> {
    const now = Date.now();
    return db.tasks
      .where('projectId')
      .equals(projectId)
      .filter((t) => t.phase === phase)
      .modify((task) => {
        task.status = 'pending';
        task.attempts = 0;
        delete task.error;
        delete task.retryUntil;
        delete task.lastErrorKind;
        delete task.lastErrorStatus;
        delete task.lastErrorMessage;
        delete task.diagnostics;
        task.updatedAt = now;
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
      diagnostics?: TaskDiagnostics;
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
        ...(info.diagnostics !== undefined
          ? { diagnostics: sanitizeDiagnostics(info.diagnostics) }
          : {}),
        retryUntil: Date.now() + info.waitMs,
        updatedAt: Date.now(),
      };
      await db.tasks.put(next);
    });
  },
};
