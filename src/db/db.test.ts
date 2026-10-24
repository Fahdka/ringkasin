import { beforeEach, describe, expect, it } from 'vitest';
import { db, recoverCrashedTasks } from './db';
import {
  cachesRepo,
  chunksRepo,
  nodesRepo,
  outlinesRepo,
  pagesRepo,
  projectsRepo,
  sectionsRepo,
  settingsRepo,
  sourcesRepo,
  tasksRepo,
  usageRepo,
} from './repos';
import type {
  ChunkRecord,
  NodeRecord,
  PageRecord,
  ProjectRecord,
  SectionRecord,
  SourceRecord,
  TaskRecord,
} from './types';

const project = (id = 'p1', updatedAt = 1): ProjectRecord => ({
  id,
  name: 'Proyek',
  courseName: 'Basis Data',
  presetId: 'kisi_kisi',
  outputLang: 'id',
  density: 'seimbang',
  customInstructions: '',
  createdAt: 1,
  updatedAt,
});

const source = (id: string, order: number, projectId = 'p1'): SourceRecord => ({
  id,
  projectId,
  name: `${id}.pdf`,
  kind: 'pdf',
  mime: 'application/pdf',
  sizeBytes: 100,
  enabled: true,
  order,
  pageCount: 2,
  rawTokens: 100,
  cleanTokens: 60,
  createdAt: 1,
});

const page = (id: string, sourceId: string, index: number): PageRecord => ({
  id,
  sourceId,
  projectId: 'p1',
  index,
  rawText: 'mentah',
  cleanText: 'bersih',
  enabled: true,
  needsVision: false,
  visionMarked: false,
  tokens: 5,
});

const chunk = (id: string, sourceId: string, pageStart: number, hash = id): ChunkRecord => ({
  id,
  projectId: 'p1',
  sourceId,
  pageStart,
  pageEnd: pageStart,
  tokens: 900,
  hash,
  text: 'teks',
});

const node = (id: string, chunkHash: string, model = 'm1'): NodeRecord => ({
  id,
  projectId: 'p1',
  sourceId: 's1',
  chunkHash,
  promptVersion: 'v1',
  model,
  createdAt: 1,
  node: {
    topic: 'T',
    summary: 'S',
    keyPoints: [],
    definitions: [],
    formulas: [],
    examples: [],
    comparisons: [],
    emphasis: false,
    pages: { from: 1, to: 1 },
  },
});

const task = (
  id: string,
  status: TaskRecord['status'],
  phase: TaskRecord['phase'] = 'map',
): TaskRecord => ({
  id,
  projectId: 'p1',
  phase,
  status,
  refId: `ref-${id}`,
  attempts: 0,
  createdAt: 1,
  updatedAt: 1,
});

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe('schema', () => {
  it('declares every required table', () => {
    expect(db.tables.map((t) => t.name).sort()).toEqual(
      [
        'caches',
        'chunks',
        'nodes',
        'outlines',
        'pages',
        'projects',
        'sections',
        'settings',
        'sources',
        'tasks',
        'usage',
      ].sort(),
    );
  });
  it('declares the required indexes', () => {
    expect(db.tasks.schema.idxByName['[projectId+phase+status]']).toBeDefined();
    expect(db.nodes.schema.idxByName['chunkHash']).toBeDefined();
    expect(db.pages.schema.idxByName['sourceId']).toBeDefined();
  });
});

describe('projectsRepo', () => {
  it('puts, gets, lists by recency, and deletes', async () => {
    await projectsRepo.put(project('a', 1));
    await projectsRepo.bulkPut([project('b', 3), project('c', 2)]);
    expect(await projectsRepo.count()).toBe(3);
    expect((await projectsRepo.get('b'))?.updatedAt).toBe(3);
    expect((await projectsRepo.listRecent()).map((p) => p.id)).toEqual(['b', 'c', 'a']);
    await projectsRepo.delete('a');
    expect(await projectsRepo.get('a')).toBeUndefined();
  });
  it('deletes a project with everything that belongs to it, in one transaction', async () => {
    await projectsRepo.put(project('p1'));
    await projectsRepo.put(project('other'));
    await sourcesRepo.bulkPut([source('s1', 0), source('s2', 0, 'other')]);
    await pagesRepo.put(page('pg1', 's1', 1));
    await chunksRepo.put(chunk('c1', 's1', 1));
    await nodesRepo.put(node('n1', 'c1'));
    await outlinesRepo.put({ projectId: 'p1', sections: [], updatedAt: 1 });
    await sectionsRepo.put({
      id: 'sec1',
      projectId: 'p1',
      order: 0,
      title: 'T',
      blocks: [],
      updatedAt: 1,
    });
    await tasksRepo.put(task('t1', 'done'));
    await usageRepo.append({
      id: 'u1',
      projectId: 'p1',
      phase: 'map',
      model: 'm',
      inputTokens: 1,
      outputTokens: 1,
      cachedTokens: 0,
      ms: 1,
      at: 1,
    });
    await cachesRepo.put({
      name: 'cache1',
      projectId: 'p1',
      model: 'm',
      prefixHash: 'h',
      expiresAt: 9,
    });

    await projectsRepo.deleteCascade('p1');

    expect(await projectsRepo.get('p1')).toBeUndefined();
    expect(await projectsRepo.get('other')).toBeDefined();
    expect(await sourcesRepo.listByProject('p1')).toEqual([]);
    expect(await sourcesRepo.get('s2')).toBeDefined();
    expect(await db.pages.count()).toBe(0);
    expect(await chunksRepo.count()).toBe(0);
    expect(await nodesRepo.count()).toBe(0);
    expect(await outlinesRepo.count()).toBe(0);
    expect(await sectionsRepo.count()).toBe(0);
    expect(await tasksRepo.count()).toBe(0);
    expect(await usageRepo.count()).toBe(0);
    expect(await cachesRepo.count()).toBe(0);
  });
});

describe('sourcesRepo', () => {
  it('lists by project in order and toggles enabled', async () => {
    await sourcesRepo.bulkPut([source('b', 2), source('a', 1), source('x', 0, 'other')]);
    expect((await sourcesRepo.listByProject('p1')).map((s) => s.id)).toEqual(['a', 'b']);
    await sourcesRepo.setEnabled('a', false);
    expect((await sourcesRepo.get('a'))?.enabled).toBe(false);
  });
  it('cascades to pages, chunks, and nodes of the source only', async () => {
    await sourcesRepo.bulkPut([source('s1', 0), source('s2', 1)]);
    await pagesRepo.bulkPut([page('p1a', 's1', 1), page('p2a', 's2', 1)]);
    await chunksRepo.bulkPut([chunk('c1', 's1', 1), chunk('c2', 's2', 1)]);
    await nodesRepo.bulkPut([node('n1', 'c1'), { ...node('n2', 'c2'), sourceId: 's2' }]);
    await sourcesRepo.deleteCascade('s1');
    expect(await sourcesRepo.get('s1')).toBeUndefined();
    expect((await db.pages.toArray()).map((p) => p.id)).toEqual(['p2a']);
    expect((await chunksRepo.all()).map((c) => c.id)).toEqual(['c2']);
    expect((await nodesRepo.all()).map((n) => n.id)).toEqual(['n2']);
  });
});

describe('pagesRepo', () => {
  it('lists by source in page order and updates flags and text', async () => {
    await pagesRepo.bulkPut([page('b', 's1', 2), page('a', 's1', 1), page('z', 's2', 1)]);
    expect((await pagesRepo.listBySource('s1')).map((p) => p.id)).toEqual(['a', 'b']);
    await pagesRepo.setEnabled('a', false);
    await pagesRepo.markVision('a', true);
    await pagesRepo.setVisionText('a', 'transkrip');
    expect(await pagesRepo.get('a')).toMatchObject({
      enabled: false,
      visionMarked: true,
      visionText: 'transkrip',
    });
  });
  it('replaces the pages of a source atomically', async () => {
    await pagesRepo.bulkPut([page('old1', 's1', 1), page('old2', 's1', 2), page('keep', 's2', 1)]);
    await pagesRepo.replaceForSource('s1', [page('new1', 's1', 1)]);
    expect((await db.pages.toArray()).map((p) => p.id).sort()).toEqual(['keep', 'new1']);
  });
  it('stores and retrieves image array buffers', async () => {
    const buffer = new Uint8Array([1, 2, 3, 4, 5]).buffer;
    await pagesRepo.put({ ...page('img', 's1', 1), image: buffer });
    const stored = await pagesRepo.get('img');
    expect(stored?.image).toBeDefined();
    expect(new Uint8Array(stored!.image!)).toEqual(new Uint8Array([1, 2, 3, 4, 5]));
  });
});

describe('chunksRepo', () => {
  it('lists by project and source, finds by hash, and replaces per source', async () => {
    await chunksRepo.bulkPut([
      chunk('c2', 's1', 5, 'h2'),
      chunk('c1', 's1', 1, 'h1'),
      chunk('c3', 's2', 1, 'h3'),
    ]);
    expect((await chunksRepo.listByProject('p1')).length).toBe(3);
    expect((await chunksRepo.listBySource('s1')).map((c) => c.id)).toEqual(['c1', 'c2']);
    expect((await chunksRepo.findByHash('h3'))?.id).toBe('c3');
    expect(await chunksRepo.findByHash('none')).toBeUndefined();
    await chunksRepo.replaceForSource('s1', [chunk('c9', 's1', 1, 'h9')]);
    expect((await chunksRepo.all()).map((c) => c.id).sort()).toEqual(['c3', 'c9']);
  });
});

describe('nodesRepo', () => {
  it('looks up the Map cache by chunk hash, prompt version, and model', async () => {
    await nodesRepo.bulkPut([
      node('n1', 'h1', 'm1'),
      node('n2', 'h1', 'm2'),
      node('n3', 'h2', 'm1'),
    ]);
    expect((await nodesRepo.findCached('h1', 'v1', 'm1')).map((n) => n.id)).toEqual(['n1']);
    expect(await nodesRepo.findCached('h1', 'v2', 'm1')).toEqual([]);
    expect(await nodesRepo.findCached('h1', 'v1', 'm3')).toEqual([]);
    expect((await nodesRepo.listByChunkHash('h1')).length).toBe(2);
    expect((await nodesRepo.listByProject('p1')).length).toBe(3);
  });
});

describe('outlinesRepo and sectionsRepo', () => {
  it('stores one outline per project', async () => {
    await outlinesRepo.put({
      projectId: 'p1',
      sections: [{ id: 's', title: 'A', nodeIds: ['n1'] }],
      updatedAt: 1,
    });
    await outlinesRepo.put({ projectId: 'p1', sections: [], updatedAt: 2 });
    expect(await outlinesRepo.count()).toBe(1);
    expect((await outlinesRepo.getForProject('p1'))?.updatedAt).toBe(2);
  });
  it('lists sections in order and reorders them', async () => {
    const sec = (id: string, order: number): SectionRecord => ({
      id,
      projectId: 'p1',
      order,
      title: id,
      blocks: [],
      updatedAt: 1,
    });
    await sectionsRepo.bulkPut([sec('a', 0), sec('b', 1), sec('c', 2)]);
    expect((await sectionsRepo.listByProject('p1')).map((s) => s.id)).toEqual(['a', 'b', 'c']);
    await sectionsRepo.reorder(['c', 'a', 'b']);
    expect((await sectionsRepo.listByProject('p1')).map((s) => s.id)).toEqual(['c', 'a', 'b']);
  });
});

describe('tasksRepo', () => {
  it('queries by project, phase, and status', async () => {
    await tasksRepo.bulkPut([
      task('t1', 'pending'),
      task('t2', 'pending', 'reduce'),
      task('t3', 'done'),
      { ...task('t4', 'pending'), projectId: 'other' },
    ]);
    expect((await tasksRepo.listByProject('p1')).length).toBe(3);
    expect((await tasksRepo.listByPhaseStatus('p1', 'map', 'pending')).map((t) => t.id)).toEqual([
      't1',
    ]);
    expect((await tasksRepo.listByPhaseStatus('p1', 'reduce', 'pending')).map((t) => t.id)).toEqual(
      ['t2'],
    );
    expect(await tasksRepo.listByPhaseStatus('p1', 'outline', 'pending')).toEqual([]);
  });
  it('persists transitions, counts attempts, and keeps the error only on error', async () => {
    await tasksRepo.put(task('t1', 'pending'));
    await tasksRepo.setStatus('t1', 'running');
    expect(await tasksRepo.get('t1')).toMatchObject({ status: 'running', attempts: 1 });
    await tasksRepo.setStatus('t1', 'error', 'Batas permintaan tercapai.');
    expect(await tasksRepo.get('t1')).toMatchObject({
      status: 'error',
      error: 'Batas permintaan tercapai.',
    });
    await tasksRepo.setStatus('t1', 'pending');
    expect((await tasksRepo.get('t1'))?.error).toBeUndefined();
    await expect(tasksRepo.setStatus('missing', 'done')).rejects.toThrow('Task tidak ditemukan');
  });
});

describe('recoverCrashedTasks', () => {
  it('resets running tasks to pending and leaves the others untouched', async () => {
    await tasksRepo.bulkPut([
      task('r1', 'running'),
      task('r2', 'running', 'reduce'),
      task('d1', 'done'),
      task('e1', 'error'),
      task('p1', 'pending'),
      task('s1', 'skipped'),
    ]);
    const reset = await recoverCrashedTasks();
    expect(reset).toBe(2);
    const byId = Object.fromEntries((await tasksRepo.all()).map((t) => [t.id, t.status]));
    expect(byId).toEqual({
      r1: 'pending',
      r2: 'pending',
      d1: 'done',
      e1: 'error',
      p1: 'pending',
      s1: 'skipped',
    });
  });
  it('returns 0 when nothing was running', async () => {
    await tasksRepo.put(task('d1', 'done'));
    expect(await recoverCrashedTasks()).toBe(0);
  });
});

describe('usageRepo', () => {
  it('appends ledger rows and totals them per phase', async () => {
    const row = (id: string, phase: 'map' | 'reduce', input: number, at: number) => ({
      id,
      projectId: 'p1',
      phase,
      model: 'm',
      inputTokens: input,
      outputTokens: 10,
      cachedTokens: 2,
      ms: 100,
      at,
    });
    await usageRepo.append(row('u1', 'map', 1000, 2));
    await usageRepo.append(row('u2', 'map', 500, 1));
    await usageRepo.append(row('u3', 'reduce', 3000, 3));
    expect((await usageRepo.listByProject('p1')).map((u) => u.id)).toEqual(['u2', 'u1', 'u3']);
    const totals = await usageRepo.totalsByPhase('p1');
    expect(totals.map).toEqual({
      calls: 2,
      inputTokens: 1500,
      outputTokens: 20,
      cachedTokens: 4,
      thoughtsTokens: 0,
      ms: 200,
    });
    expect(totals.reduce.inputTokens).toBe(3000);
    expect(totals.vision.calls).toBe(0);
  });
});

describe('cachesRepo', () => {
  it('treats expired caches as missing and deletes them', async () => {
    await cachesRepo.bulkPut([
      { name: 'live', projectId: 'p1', model: 'm', prefixHash: 'h', expiresAt: 2000 },
      { name: 'dead', projectId: 'p1', model: 'm', prefixHash: 'h', expiresAt: 500 },
    ]);
    expect((await cachesRepo.getValid('live', 1000))?.name).toBe('live');
    expect(await cachesRepo.getValid('dead', 1000)).toBeUndefined();
    expect((await cachesRepo.findForProject('p1', 'm', 'h', 1000))?.name).toBe('live');
    expect(await cachesRepo.findForProject('p1', 'm', 'other', 1000)).toBeUndefined();
    expect(await cachesRepo.deleteExpired(1000)).toBe(1);
    expect(await cachesRepo.count()).toBe(1);
  });
});

describe('settingsRepo', () => {
  it('stores typed values with fallbacks', async () => {
    expect(await settingsRepo.get('theme')).toBeUndefined();
    expect(await settingsRepo.getOr('theme', 'system')).toBe('system');
    await settingsRepo.set('theme', 'dark');
    await settingsRepo.set('tokenCalibration', 1.25);
    expect(await settingsRepo.get('theme')).toBe('dark');
    expect(await settingsRepo.get('tokenCalibration')).toBe(1.25);
    await settingsRepo.remove('theme');
    expect(await settingsRepo.get('theme')).toBeUndefined();
  });
  it('clears the API key and never includes it in a backup listing', async () => {
    await settingsRepo.set('apiKey', 'rahasia');
    await settingsRepo.set('mapModel', 'model-x');
    expect((await settingsRepo.allExceptApiKey()).map((s) => s.key)).toEqual(['mapModel']);
    await settingsRepo.clearApiKey();
    expect(await settingsRepo.get('apiKey')).toBeUndefined();
    expect(await settingsRepo.get('mapModel')).toBe('model-x');
  });
});
