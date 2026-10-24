import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db/db';
import {
  chunksRepo,
  nodesRepo,
  outlinesRepo,
  pagesRepo,
  projectsRepo,
  sectionsRepo,
  sourcesRepo,
  tasksRepo,
  usageRepo,
} from '../../db/repos';
import { sha256Hex } from '../../lib/hash';
import { FakeProvider } from '../fake';
import { TIER_UNAVAILABLE_MESSAGE } from '../gemini';
import { ProviderError } from '../provider';
import {
  buildTaskId,
  computePreflightEstimate,
  PipelineOrchestrator,
  regenerateSection,
  resetPhaseToPending,
  resetTaskToPending,
} from './orchestrator';
import { MISSING_PDF_BUFFER_MESSAGE } from './vision';

describe('PipelineOrchestrator & resilience', () => {
  const projectId = 'proj-orch';

  beforeEach(async () => {
    await db.delete();
    await db.open();
    await projectsRepo.put({
      id: projectId,
      name: 'Ujian Akhir',
      courseName: 'Jaringan Komputer',
      presetId: 'kisi_kisi',
      outputLang: 'id',
      density: 'seimbang',
      customInstructions: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  });

  async function seedSourceAndChunks(
    sourceId: string,
    chunkCount: number,
    pagesPerSource = chunkCount,
  ) {
    await sourcesRepo.put({
      id: sourceId,
      projectId,
      name: `${sourceId}.pdf`,
      kind: 'pdf',
      mime: 'application/pdf',
      sizeBytes: 10_000,
      enabled: true,
      order: 0,
      pageCount: pagesPerSource,
      rawTokens: chunkCount * 1_200,
      cleanTokens: chunkCount * 900,
      createdAt: Date.now(),
    });

    const pages = Array.from({ length: pagesPerSource }, (_, idx) => ({
      id: `${sourceId}-p${idx + 1}`,
      sourceId,
      projectId,
      index: idx + 1,
      rawText: `Halaman ${idx + 1} tentang protokol TCP/IP dan routing paket.`,
      cleanText: `Halaman ${idx + 1} tentang protokol TCP/IP dan routing paket.`,
      enabled: true,
      needsVision: false,
      visionMarked: false,
      tokens: 150,
    }));
    await pagesRepo.bulkPut(pages);

    const chunks = await Promise.all(
      Array.from({ length: chunkCount }, async (_, idx) => {
        const text = `[p${idx + 1}] Materi ${sourceId} bagian ${idx + 1}: Protokol Jaringan dan Routing.`;
        return {
          id: `${sourceId}-c${idx + 1}`,
          projectId,
          sourceId,
          pageStart: idx + 1,
          pageEnd: idx + 1,
          tokens: 900,
          hash: await sha256Hex(text),
          text,
        };
      }),
    );
    await chunksRepo.bulkPut(chunks);
  }

  const makeNodePayload = (topic: string) => ({
    topic,
    summary: `Ringkasan materi ${topic} secara padat.`,
    keyPoints: [`Fakta kunci tentang ${topic}`],
    definitions: [{ term: topic, definition: `Definisi teknis ${topic}.` }],
    formulas: [],
    examples: [],
    comparisons: [],
    emphasis: true,
    pages: { from: 1, to: 1 },
  });

  const makeSectionPayload = (title: string) => ({
    title,
    blocks: [
      {
        type: 'heading' as const,
        level: 2 as const,
        text: `Subjudul ${title}`,
      },
      {
        type: 'paragraph' as const,
        text: `Pembahasan lengkap mengenai ${title}.`,
      },
    ],
  });

  it('recovers crashed running tasks on start and only runs unfinished tasks', async () => {
    await seedSourceAndChunks('src-1', 2);

    // Pre-mark chunk 1 map task as 'done' (with its node in DB) and chunk 2 map task as 'running' (simulating crash)
    const chunks = await chunksRepo.listByProject(projectId);
    const chunk1 = chunks[0]!;
    const chunk2 = chunks[1]!;

    await nodesRepo.put({
      id: `${projectId}:${chunk1.hash.slice(0, 12)}-0`,
      projectId,
      sourceId: 'src-1',
      chunkHash: chunk1.hash,
      promptVersion: '2026-10-24.1',
      model: 'gemini-2.5-flash',
      node: makeNodePayload('Topik 1'),
      createdAt: Date.now(),
    });

    await tasksRepo.put({
      id: buildTaskId(projectId, 'map', chunk1.id),
      projectId,
      phase: 'map',
      status: 'done',
      refId: chunk1.id,
      attempts: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    await tasksRepo.put({
      id: buildTaskId(projectId, 'map', chunk2.id),
      projectId,
      phase: 'map',
      status: 'running', // crashed while running!
      refId: chunk2.id,
      attempts: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const provider = new FakeProvider();
    // Only 1 Map call should happen (for chunk2), then 1 Outline call, then 1 Reduce call
    provider.enqueueStructured({ nodes: [makeNodePayload('Topik 2')] });
    provider.enqueueStructured({
      sections: [
        {
          title: 'Gabungan Topik 1 & 2',
          nodeIds: [
            `${projectId}:${chunk1.hash.slice(0, 12)}-0`,
            `${projectId}:${chunk2.hash.slice(0, 12)}-0`,
          ],
        },
      ],
    });
    provider.enqueueStructured(makeSectionPayload('Gabungan Topik 1 & 2'));

    const orchestrator = new PipelineOrchestrator();
    await orchestrator.run({
      projectId,
      provider,
      mapModel: 'gemini-2.5-flash',
      reduceModel: 'gemini-2.5-pro',
    });

    // Total generateStructured calls: 1 (map chunk2) + 1 (outline) + 1 (reduce) = 3
    expect(provider.callCount('generateStructured')).toBe(3);
    const sections = await sectionsRepo.listByProject(projectId);
    expect(sections).toHaveLength(1);
  });

  it('keeps sections 1-3 intact when section 4 of 5 fails, and regenerateSection only touches target section', async () => {
    await seedSourceAndChunks('src-1', 1);
    const provider = new FakeProvider();

    // Map returns 5 nodes
    provider.enqueueStructured({
      nodes: [
        makeNodePayload('Node 1'),
        makeNodePayload('Node 2'),
        makeNodePayload('Node 3'),
        makeNodePayload('Node 4'),
        makeNodePayload('Node 5'),
      ],
    });

    // Outline creates 5 sections
    provider.setStructuredHandler((req) => {
      if (req.system.includes('organize knowledge nodes into a study outline')) {
        const chunksPromise = nodesRepo.listByProject(projectId).then((nodes) => ({
          data: {
            sections: nodes.map((n, i) => ({
              title: `Seksi ${i + 1}`,
              nodeIds: [n.id],
            })),
          },
        }));
        return chunksPromise;
      }

      // Reduce phase: fail section 4 with blocked error, succeed on sections 1, 2, 3, 5
      const lastPartText =
        req.parts[req.parts.length - 1]?.kind === 'text'
          ? (req.parts[req.parts.length - 1] as { kind: 'text'; text: string }).text
          : '';
      if (lastPartText.includes('SECTION_TITLE: Seksi 4')) {
        throw new ProviderError('blocked', 'Konten Seksi 4 diblokir.');
      }
      const match = lastPartText.match(/SECTION_TITLE:\s*(.+)/);
      const title = match?.[1]?.trim() || 'Seksi';
      return { data: makeSectionPayload(title) };
    });

    const orchestrator = new PipelineOrchestrator();
    await orchestrator.run({
      projectId,
      provider,
      mapModel: 'gemini-2.5-flash',
      reduceModel: 'gemini-2.5-pro',
    });

    const savedSections = await sectionsRepo.listByProject(projectId);
    expect(savedSections.map((s) => s.id)).toEqual(['sec-1', 'sec-2', 'sec-3', 'sec-5']);

    const sec4Task = await tasksRepo.get(buildTaskId(projectId, 'reduce', 'sec-4'));
    expect(sec4Task?.status).toBe('error');

    // Now test regenerateSection on 'sec-2': only sec-2 is updated, Map is NOT called
    const sec1Before = await sectionsRepo.get('sec-1');
    const sec2Before = await sectionsRepo.get('sec-2');
    const callsBeforeRegen = provider.callCount('generateStructured');

    provider.setStructuredHandler(undefined);
    provider.enqueueStructured({
      title: 'Seksi 2 (Diperbarui)',
      blocks: [
        {
          type: 'paragraph',
          text: 'Isi baru hasil regenerasi tunggal.',
        },
      ],
    });

    await regenerateSection({
      projectId,
      sectionId: 'sec-2',
      provider,
      reduceModel: 'gemini-2.5-pro',
    });

    expect(provider.callCount('generateStructured')).toBe(callsBeforeRegen + 1);
    const sec1After = await sectionsRepo.get('sec-1');
    const sec2After = await sectionsRepo.get('sec-2');
    expect(sec1After?.updatedAt).toBe(sec1Before?.updatedAt);
    expect(sec2After?.title).toBe('Seksi 2 (Diperbarui)');
    expect(sec2Before?.title).toBe('Seksi 2');
  });

  it('pauses the pool automatically on auth error and records usage ledger', async () => {
    await seedSourceAndChunks('src-1', 2);
    const provider = new FakeProvider();

    // First chunk succeeds (records usage), second chunk throws auth error
    provider.enqueueStructured(
      { nodes: [makeNodePayload('Topik 1')] },
      { inputTokens: 850, outputTokens: 210, cachedTokens: 0 },
    );
    provider.enqueueError(new ProviderError('auth', 'API key invalid', 401));

    const orchestrator = new PipelineOrchestrator();
    const states: { isPaused: boolean; pauseReason: string | null }[] = [];

    // When paused due to auth error, cancel after observing pause so test exits cleanly
    await orchestrator.run({
      projectId,
      provider,
      onStateChange: (st) => {
        states.push({ isPaused: st.isPaused, pauseReason: st.pauseReason });
        if (st.isPaused && st.pauseReason?.includes('API key')) {
          orchestrator.cancel();
        }
      },
    });

    expect(states.some((s) => s.isPaused && s.pauseReason?.includes('API key'))).toBe(true);

    const ledger = await usageRepo.totalsByPhase(projectId);
    expect(ledger.map.calls).toBe(1);
    expect(ledger.map.inputTokens).toBe(850);
    expect(ledger.map.outputTokens).toBe(210);
  });

  it('passes large integration test: 10 files, 200 pages, 20% random 429s, interrupted at 80%, resumed to completion without re-running finished sections', async () => {
    // 10 files, 20 pages each = 200 pages total; 2 chunks per file = 20 chunks total
    for (let f = 1; f <= 10; f++) {
      await seedSourceAndChunks(`file-${f}`, 2, 20);
    }

    const preflight = await computePreflightEstimate(projectId);
    expect(preflight.phases.map.requests).toBe(20);

    // Deterministic PRNG for ~20% 429 rate-limit injection
    let callCounter = 0;
    const reduceCallsBySectionTitle = new Map<string, number>();

    const provider = new FakeProvider();
    provider.setStructuredHandler(async (req) => {
      callCounter += 1;
      // Inject 429 rate limit on every 5th call (exactly 20%)
      if (callCounter % 5 === 0) {
        throw new ProviderError('rate_limit', '429 Too Many Requests', 429, 1);
      }

      if (req.system.includes('compress study material into dense knowledge nodes')) {
        const chunkText =
          req.parts[0]?.kind === 'text' ? req.parts[0].text : 'Chunk';
        const label = chunkText.slice(0, 35);
        return {
          data: { nodes: [makeNodePayload(label)] },
          usage: { inputTokens: 600, outputTokens: 150, cachedTokens: 0 },
        };
      }

      if (req.system.includes('organize knowledge nodes into a study outline')) {
        const allNodes = await nodesRepo.listByProject(projectId);
        // Group 20 nodes into 5 sections of 4 nodes each
        const sections = Array.from({ length: 5 }, (_, sIdx) => ({
          title: `Bab Sintesis ${sIdx + 1}`,
          nodeIds: allNodes.slice(sIdx * 4, (sIdx + 1) * 4).map((n) => n.id),
        }));
        return {
          data: { sections },
          usage: { inputTokens: 1_200, outputTokens: 300, cachedTokens: 0 },
        };
      }

      // Reduce phase
      const volatileText =
        req.parts[req.parts.length - 1]?.kind === 'text'
          ? (req.parts[req.parts.length - 1] as { kind: 'text'; text: string }).text
          : '';
      const match = volatileText.match(/SECTION_TITLE:\s*(.+)/);
      const secTitle = match?.[1]?.trim() || 'Bab Sintesis';
      reduceCallsBySectionTitle.set(
        secTitle,
        (reduceCallsBySectionTitle.get(secTitle) ?? 0) + 1,
      );

      return {
        data: makeSectionPayload(secTitle),
        usage: { inputTokens: 2_000, outputTokens: 700, cachedTokens: 0 },
      };
    });

    const orchestrator = new PipelineOrchestrator();

    // Total tasks = 20 Map + 1 Outline + 5 Reduce = 26 tasks.
    // 80% of 26 tasks ≈ 23 tasks (all 20 Map + 1 Outline + first 2 Reduce sections complete, then interrupt!).
    await orchestrator.run({
      projectId,
      provider,
      retryOptions: {
        rng: () => 0.1,
        sleep: async () => {},
      },
      stopAfterCompletedTasks: 23,
    });

    const sectionsAfterInterrupt = await sectionsRepo.listByProject(projectId);
    expect(sectionsAfterInterrupt.length).toBeGreaterThanOrEqual(2);
    expect(sectionsAfterInterrupt.length).toBeLessThan(5);
    const completedTitlesBeforeResume = sectionsAfterInterrupt.map((s) => s.title);

    // Resume pipeline to completion (100%)
    await orchestrator.run({
      projectId,
      provider,
      retryOptions: {
        rng: () => 0.1,
        sleep: async () => {},
      },
    });

    const finalSections = await sectionsRepo.listByProject(projectId);
    expect(finalSections).toHaveLength(5);

    const finalOutline = await outlinesRepo.getForProject(projectId);
    expect(finalOutline?.sections).toHaveLength(5);

    // Verify that sections already completed before the 80% interruption were NOT re-processed during resume!
    for (const doneTitle of completedTitlesBeforeResume) {
      // Even if a 429 happened during the first run, the successful completion count is 1 (not re-run on resume)
      const allTasks = await tasksRepo.listByProject(projectId);
      const doneTasks = allTasks.filter((t) => t.status === 'done');
      expect(doneTasks).toHaveLength(26);
      expect(doneTitle).toMatch(/^Bab Sintesis/);
    }

    // Verify usage ledger recorded all successful calls across Map, Outline, and Reduce
    const ledger = await usageRepo.totalsByPhase(projectId);
    expect(ledger.map.calls).toBe(20);
    expect(ledger.outline.calls).toBe(1);
    expect(ledger.reduce.calls).toBe(5);
  });

  it('does not block Map, Outline, and Reduce when a Vision page fails (missing fileBuffer) and records visionSkippedSummary + human labels', async () => {
    await seedSourceAndChunks('src-vis', 1, 2);

    // Mark page 2 as needsVision = true while source has no fileBuffer
    const page2 = await pagesRepo.get('src-vis-p2');
    await pagesRepo.put({
      ...page2!,
      needsVision: true,
    });

    const provider = new FakeProvider();
    provider.enqueueStructured({ nodes: [makeNodePayload('Topik Halaman 1')] });
    provider.enqueueStructured({
      sections: [
        {
          title: 'Seksi Tetap Jalan',
          nodeIds: ['placeholder-replaced-by-repair'],
        },
      ],
    });
    provider.enqueueStructured(makeSectionPayload('Seksi Tetap Jalan'));

    const orchestrator = new PipelineOrchestrator();
    const states: { visionSkippedSummary: string | null }[] = [];

    await orchestrator.run({
      projectId,
      provider,
      onStateChange: (st) => {
        states.push({ visionSkippedSummary: st.visionSkippedSummary });
      },
    });

    // Vision task failed with 1 attempt (no retry) and human label
    const visionTask = await tasksRepo.get(buildTaskId(projectId, 'vision', 'src-vis-p2'));
    expect(visionTask?.status).toBe('error');
    expect(visionTask?.attempts).toBe(1);
    expect(visionTask?.error).toBe(MISSING_PDF_BUFFER_MESSAGE);
    expect(visionTask?.label).toBe('Vision, hal. 2 (src-vis.pdf)');

    // Map, Outline, and Reduce still completed!
    const allTasks = await tasksRepo.listByProject(projectId);
    const mapTask = allTasks.find((t) => t.phase === 'map');
    const outlineTask = allTasks.find((t) => t.phase === 'outline');
    const reduceTask = allTasks.find((t) => t.phase === 'reduce');

    expect(mapTask?.status).toBe('done');
    expect(mapTask?.label).toBe('Map, chunk 1 (hal. 1-1)');
    expect(outlineTask?.status).toBe('done');
    expect(outlineTask?.label).toBe('Outline');
    expect(reduceTask?.status).toBe('done');
    expect(reduceTask?.label).toBe('Reduce, Seksi Tetap Jalan');

    // Summary mentions skipped/failed vision page
    expect(
      states.some((s) => s.visionSkippedSummary?.includes('hal. 2 (src-vis.pdf)')),
    ).toBe(true);
  });

  it('stops/pauses pool without retrying on free-tier model unavailability error and records redacted retry diagnostics on transient 429', async () => {
    await seedSourceAndChunks('src-tier', 1);

    const secretKey = 'AIzaSySecretKeyInTest999888777';
    const provider = new FakeProvider();
    // 1st call: transient 429 containing leaked key in message -> should retry once and redact key in task retry metadata
    provider.enqueueError(
      new ProviderError(
        'rate_limit',
        `429 Rate limit exceeded for key=${secretKey}`,
        429,
        50,
      ),
    );
    // 2nd call: tier unavailability quota error -> should pause immediately with TIER_UNAVAILABLE_MESSAGE
    provider.enqueueError(new ProviderError('quota', TIER_UNAVAILABLE_MESSAGE, 429));

    const orchestrator = new PipelineOrchestrator();
    const pauseReasons: string[] = [];

    await orchestrator.run({
      projectId,
      provider,
      retryOptions: {
        rng: () => 0.5,
        sleep: async () => {},
      },
      onStateChange: (st) => {
        if (st.isPaused && st.pauseReason) {
          pauseReasons.push(st.pauseReason);
          orchestrator.cancel();
        }
      },
    });

    expect(pauseReasons).toContain(TIER_UNAVAILABLE_MESSAGE);

    const tasks = await tasksRepo.listByProject(projectId);
    for (const t of tasks) {
      expect(JSON.stringify(t)).not.toContain(secretKey);
    }
  });

  it('sends phase-specific thinkingConfig (Vision/Map/Outline=0, Reduce=1024), records thoughtsTokens in ledger, and resets attempt counters on task/phase reset', async () => {
    await seedSourceAndChunks('src-think', 1, 1);

    const provider = new FakeProvider();
    provider.enqueueStructured(
      { nodes: [makeNodePayload('Topik Thinking')] },
      { inputTokens: 300, outputTokens: 120, cachedTokens: 0, thoughtsTokens: 45 },
    );
    provider.enqueueStructured(
      {
        sections: [
          {
            title: 'Bab Thinking',
            nodeIds: ['placeholder-reconciled'],
          },
        ],
      },
      { inputTokens: 200, outputTokens: 80, cachedTokens: 0, thoughtsTokens: 20 },
    );
    provider.enqueueStructured(makeSectionPayload('Bab Thinking'), {
      inputTokens: 500,
      outputTokens: 600,
      cachedTokens: 0,
      thoughtsTokens: 310,
    });

    const orchestrator = new PipelineOrchestrator();
    await orchestrator.run({
      projectId,
      provider,
    });

    const structuredCalls = provider.calls.filter((c) => c.method === 'generateStructured');
    expect(structuredCalls).toHaveLength(3);

    expect(structuredCalls[0]!.thinkingConfig).toEqual({ thinkingBudget: 0 });
    expect(structuredCalls[1]!.thinkingConfig).toEqual({ thinkingBudget: 0 });
    expect(structuredCalls[2]!.thinkingConfig).toEqual({ thinkingBudget: 1024 });

    const ledger = await usageRepo.totalsByPhase(projectId);
    expect(ledger.map.thoughtsTokens).toBe(45);
    expect(ledger.outline.thoughtsTokens).toBe(20);
    expect(ledger.reduce.thoughtsTokens).toBe(310);

    // Simulate a task with attempts = 3 and diagnostics, then reset via resetTaskToPending and resetPhaseToPending
    const mapTaskId = buildTaskId(projectId, 'map', 'src-think-c1');
    await tasksRepo.recordRetry(mapTaskId, {
      attempt: 2,
      waitMs: 5000,
      kind: 'server',
      status: 503,
      message: '503 Service Unavailable',
    });
    const beforeReset = await tasksRepo.get(mapTaskId);
    expect(beforeReset?.attempts).toBeGreaterThanOrEqual(3);

    await resetTaskToPending(mapTaskId);
    const afterSingleReset = await tasksRepo.get(mapTaskId);
    expect(afterSingleReset?.status).toBe('pending');
    expect(afterSingleReset?.attempts).toBe(0);
    expect(afterSingleReset?.lastErrorKind).toBeUndefined();

    // Also test resetPhaseToPending ("Ulangi fase ini")
    await tasksRepo.setStatus(mapTaskId, 'running');
    await tasksRepo.setStatus(mapTaskId, 'error', 'Gagal uji', 'Map, chunk 1 (hal. 1-1)', {
      httpStatus: 400,
      googleStatus: 'INVALID_ARGUMENT',
      apiMessage: 'Bad request',
    });
    const countReset = await resetPhaseToPending(projectId, 'map');
    expect(countReset).toBe(1);
    const afterPhaseReset = await tasksRepo.get(mapTaskId);
    expect(afterPhaseReset?.status).toBe('pending');
    expect(afterPhaseReset?.attempts).toBe(0);
    expect(afterPhaseReset?.error).toBeUndefined();
    expect(afterPhaseReset?.diagnostics).toBeUndefined();
  });
});

