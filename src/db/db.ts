import Dexie, { type Table } from 'dexie';
import type {
  CacheRecord,
  ChunkRecord,
  NodeRecord,
  OutlineRecord,
  PageRecord,
  ProjectRecord,
  SectionRecord,
  SettingRecord,
  SourceRecord,
  TaskRecord,
  UsageRecord,
} from './types';

export class RingkasinDB extends Dexie {
  readonly projects: Table<ProjectRecord, string>;
  readonly sources: Table<SourceRecord, string>;
  readonly pages: Table<PageRecord, string>;
  readonly chunks: Table<ChunkRecord, string>;
  readonly nodes: Table<NodeRecord, string>;
  readonly outlines: Table<OutlineRecord, string>;
  readonly sections: Table<SectionRecord, string>;
  readonly tasks: Table<TaskRecord, string>;
  readonly usage: Table<UsageRecord, string>;
  readonly caches: Table<CacheRecord, string>;
  readonly settings: Table<SettingRecord, string>;

  constructor(name = 'ringkasin') {
    super(name);
    this.version(1).stores({
      projects: 'id, updatedAt',
      sources: 'id, projectId, [projectId+order]',
      pages: 'id, sourceId, projectId, [sourceId+index]',
      chunks: 'id, projectId, sourceId, hash',
      nodes: 'id, projectId, sourceId, chunkHash, [chunkHash+promptVersion+model]',
      outlines: 'projectId',
      sections: 'id, projectId, [projectId+order]',
      tasks: 'id, projectId, status, refId, [projectId+phase+status]',
      usage: 'id, projectId, [projectId+phase], at',
      caches: 'name, projectId, expiresAt',
      settings: 'key',
    });
    this.projects = this.table('projects');
    this.sources = this.table('sources');
    this.pages = this.table('pages');
    this.chunks = this.table('chunks');
    this.nodes = this.table('nodes');
    this.outlines = this.table('outlines');
    this.sections = this.table('sections');
    this.tasks = this.table('tasks');
    this.usage = this.table('usage');
    this.caches = this.table('caches');
    this.settings = this.table('settings');
  }
}

export const db = new RingkasinDB();

/**
 * Crash recovery: a task left in `running` (refresh, crash, closed tab) goes back to `pending`.
 * Returns how many tasks were reset. Call once at app start.
 */
export async function recoverCrashedTasks(database: RingkasinDB = db): Promise<number> {
  const now = Date.now();
  return database.tasks
    .where('status')
    .equals('running')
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
}
