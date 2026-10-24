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
  /** Persists a state transition; `error` is stored only for the `error` status. */
  async setStatus(id: string, status: TaskStatus, error?: string): Promise<void> {
    await db.transaction('rw', db.tasks, async () => {
      const task = await db.tasks.get(id);
      if (!task) throw new Error(`Task tidak ditemukan: ${id}`);
      const next: TaskRecord = { ...task, status, updatedAt: Date.now() };
      if (status === 'running') next.attempts = task.attempts + 1;
      if (status === 'error' && error !== undefined) next.error = error;
      else delete next.error;
      await db.tasks.put(next);
    });
  },
};
