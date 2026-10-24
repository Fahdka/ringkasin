# STATE (updated: stage 3, 2026-10-24)
## Status
typecheck ok | lint ok | tests: 24/208 pass | build ok | placeholders: none
## Decisions that affect later stages (max 8 lines)
- PageRecord.image and SourceRecord.fileBuffer (for vision PDFs) stored as ArrayBuffer; pdf.ts always slices buffers (`buffer.slice(0)`) before worker transfer.
- NodeRecord IDs are project-scoped (`${projectId}:${hash12}-${idx}`) so Map cache hits clone cleanly across projects without overwriting.
- Fallback model IDs in `config/models.ts` are unverified defaults; `listModels()` + `pickDefaultModels()` dynamically selects newest `flash`/`lite` and `pro` models.
- Explicit caching (`cache.ts`) uses configurable `explicitCacheMinTokens`, catches HTTP 400 min-token errors per model in Dexie, and falls back to implicit caching.
- `GeminiProvider` tries `responseJsonSchema` first and falls back to JSON mode + Zod validation if rejected with HTTP 400.
- `PipelineOrchestrator` persists task transitions before/after every call, recovers crashed `running` tasks, and supports isolated `regenerateSection`.
## Modules (one line per file: path — key exports)
src/ast/schema.ts — Block, SectionOutput, KnowledgeNode, MapOutput, Outline, toGeminiJsonSchema(schema)
src/ast/ids.ts — newId(), addIds(section)
src/ast/inline.ts — parseInline(text): Run[]
src/ast/latex.ts — latexToUnicode(latex): { text, warnings }
src/config/limits.ts — CHUNK_LIMITS, OUTPUT_CAPS, REDUCE_LIMITS, CONCURRENCY, RETRY, CACHE, INGEST_LIMITS
src/config/presets.ts — PRESETS, getPreset(id), PresetId, Density
src/config/models.ts — FALLBACK_MAP_MODEL, FALLBACK_REDUCE_MODEL, pickDefaultModels(models), isModelInList(id, models)
src/db/db.ts — db, RingkasinDB, recoverCrashedTasks()
src/db/repos/* — projectsRepo, sourcesRepo, pagesRepo, chunksRepo, nodesRepo, outlinesRepo, sectionsRepo, tasksRepo, usageRepo, cachesRepo, settingsRepo
src/ingest/* — parsePdf, renderPdfPageToJpeg, parseDocx, parsePptx, parseTextContent, processImage, cleanSource, dedupParagraphs, chunkSource, routeAndParseFile
src/ai/provider.ts — AIProvider, ProviderError, Part, GenerateRequest, GenerateResult, TextRequest, Usage
src/ai/gemini.ts — GeminiProvider, mapToProviderError(err), parseRetryAfterMs(raw), formatZodIssues(err)
src/ai/fake.ts — FakeProvider
src/ai/retry.ts — withRetry(fn, options?), computeBackoffMs(attempt, options?), isRetryableKind(kind)
src/ai/pool.ts — TaskPool
src/ai/calibrate.ts — getCalibrationMultiplier(), recordCalibrationObservation(actual, estimated), estimateCalibratedTokens(text)
src/ai/cache.ts — resolveOrCreateExplicitCache(args), evictCacheHandle(name, provider?)
src/ai/prompts/index.ts — PROMPT_VERSION, MAP_SYSTEM, VISION_SYSTEM, OUTLINE_SYSTEM, REDUCE_BASE, fillTemplate(tpl, vars), buildReduceSystemPrompt(opts)
src/ai/pipeline/vision.ts — runVisionForPage(args), rejoinVisionSourcesToChunks(projectId, sourceIds)
src/ai/pipeline/map.ts — runMapForChunk(args), buildNodeId(projectId, chunkHash, index)
src/ai/pipeline/outline.ts — runOutlinePhase(args), reconcileOutline(rawOutline, validNodes)
src/ai/pipeline/reduce.ts — runReduceForSection(args), extractCoveredTermsFromSections(sections)
src/ai/pipeline/orchestrator.ts — PipelineOrchestrator, defaultOrchestrator, computePreflightEstimate(projectId), regenerateSection(opts), resetTaskToPending(id)
src/state/ui.ts — useUIStore
src/ui/* — TopBar, DropZone, SourceList, PageGrid, AccurateTokenButton, ingestPipeline, PromptPanel, PreflightPanel, PipelinePanel, ResultPreviewPanel, SettingsModal
## Open issues (max 6 lines)
- Real Gemini API calls (`generateContent`, `countTokens`, `models.list`, `caches.create`) are unverified in CI; `npm run smoke:gemini` is provided for manual check.
- Full inline block editor and outline drag/merge editor in Hasil tab are scheduled for Stage 5.
## Next
Stage 4: `src/docx/options.ts`, `src/docx/styles.ts`, `src/docx/blocks/*.ts`, `src/docx/compile.ts`, `src/docx/export.ts`
