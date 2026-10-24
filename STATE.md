# STATE (updated: stage 3B, 2026-10-24)
## Status
typecheck ok | lint ok | tests: 24/215 pass | build ok | placeholders: none
## Decisions that affect later stages (max 8 lines)
- `SourceRecord.fileBuffer` stored as `ArrayBuffer` for all PDFs `<= 25 MB` (`maxStoredPdfBufferBytes`); missing `fileBuffer` on Vision throws non-retryable `invalid_output` error and does not block Map/Outline/Reduce.
- `NodeRecord` IDs are project-scoped (`${projectId}:${hash12}-${idx}`) so Map cache hits clone cleanly across projects without overwriting.
- Two model modes (`free` default, `quality`, plus `custom` on manual edit) persisted in `settingsRepo` (`modelMode`); `pickModelsForMode()` picks `flash-lite` + `flash` for `free` (never `pro`) and `flash` + `pro` for `quality`.
- Mode concurrency (`CONCURRENCY_BY_MODE`): `free` uses `{map:2, vision:1, outline:1, reduce:1}`; `quality`/`custom` uses `{map:3, vision:2, outline:1, reduce:2}`.
- Tier-unavailability errors (`limit: 0` / free-tier denial) map to `ProviderError('quota', TIER_UNAVAILABLE_MESSAGE)` without retry and pause the pool immediately.
- `redactApiKey` scrubs `AIza...`, `key=...`, and known API keys from all `ProviderError` and `TaskRecord` error/retry fields.
- Explicit caching (`cache.ts`) uses configurable `explicitCacheMinTokens`, remembers per-model HTTP 400 min-token rejections in Dexie, and falls back to implicit caching.
- `PipelineOrchestrator` assigns human-readable task labels, persists retry diagnostics (`lastErrorKind`, `lastErrorStatus`, `lastErrorMessage`, `retryUntil`), and supports `disableVisionPageAndSkipTask`.
## Modules (one line per file: path — key exports)
src/ast/schema.ts — Block, SectionOutput, KnowledgeNode, MapOutput, Outline, toGeminiJsonSchema(schema)
src/ast/ids.ts — newId(), addIds(section)
src/ast/inline.ts — parseInline(text): Run[]
src/ast/latex.ts — latexToUnicode(latex): { text, warnings }
src/config/limits.ts — CHUNK_LIMITS, OUTPUT_CAPS, REDUCE_LIMITS, CONCURRENCY, CONCURRENCY_BY_MODE, RETRY, CACHE, INGEST_LIMITS
src/config/presets.ts — PRESETS, getPreset(id), PresetId, Density
src/config/models.ts — ModelMode, DEFAULT_MODEL_MODE, MODE_META, pickModelsForMode(models, mode), detectModelMode(cur, models), getConcurrencyForMode(mode)
src/db/db.ts — db, RingkasinDB, recoverCrashedTasks()
src/db/repos/* — projectsRepo, sourcesRepo (incl. clearAllFileBuffers), pagesRepo, chunksRepo, nodesRepo, outlinesRepo, sectionsRepo, tasksRepo (incl. recordRetry), usageRepo, cachesRepo, settingsRepo
src/ingest/* — parsePdf, renderPdfPageToJpeg, parseDocx, parsePptx, parseTextContent, processImage, cleanSource, dedupParagraphs, chunkSource, routeAndParseFile
src/ai/provider.ts — AIProvider, ProviderError, redactApiKey(text, knownKey?), Part, GenerateRequest, GenerateResult, TextRequest, Usage
src/ai/gemini.ts — GeminiProvider, TIER_UNAVAILABLE_MESSAGE, isModelUnavailableInTierError(raw), mapToProviderError(err, signal?, knownKey?)
src/ai/fake.ts — FakeProvider
src/ai/retry.ts — withRetry(fn, options?), computeBackoffMs(attempt, options?), isRetryableKind(kind)
src/ai/pool.ts — TaskPool
src/ai/calibrate.ts — getCalibrationMultiplier(), recordCalibrationObservation(actual, estimated), estimateCalibratedTokens(text)
src/ai/cache.ts — resolveOrCreateExplicitCache(args), evictCacheHandle(name, provider?)
src/ai/prompts/index.ts — PROMPT_VERSION, MAP_SYSTEM, VISION_SYSTEM, OUTLINE_SYSTEM, REDUCE_BASE, fillTemplate(tpl, vars), buildReduceSystemPrompt(opts)
src/ai/pipeline/vision.ts — MISSING_PDF_BUFFER_MESSAGE, runVisionForPage(args), disableVisionPageAndSkipTask(taskId, pageId), rejoinVisionSourcesToChunks(projectId, sourceIds)
src/ai/pipeline/map.ts — runMapForChunk(args), buildNodeId(projectId, chunkHash, index)
src/ai/pipeline/outline.ts — runOutlinePhase(args), reconcileOutline(rawOutline, validNodes)
src/ai/pipeline/reduce.ts — runReduceForSection(args), extractCoveredTermsFromSections(sections)
src/ai/pipeline/orchestrator.ts — PipelineOrchestrator, defaultOrchestrator, computePreflightEstimate(projectId), regenerateSection(opts), resetTaskToPending(id)
src/state/ui.ts — useUIStore (activeTab, isSettingsOpen, loadedModels, ingestNotice)
src/ui/* — TopBar, DropZone, SourceList, PageGrid, AccurateTokenButton, ingestPipeline, PromptPanel, PreflightPanel, PipelinePanel, ResultPreviewPanel, SettingsModal
## Open issues (max 6 lines)
- Full inline block editor and outline drag/merge editor in Hasil tab are scheduled for Stage 5.
## Next
Stage 4: `src/docx/options.ts`, `src/docx/styles.ts`, `src/docx/blocks/*.ts`, `src/docx/compile.ts`, `src/docx/export.ts`
