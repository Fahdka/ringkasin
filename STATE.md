# STATE (updated: stage 3C, 2026-10-24)
## Status
typecheck ok | lint ok | tests: 24/220 pass | build ok | placeholders: none
## Decisions that affect later stages (max 8 lines)
- `SourceRecord.fileBuffer` stored as `ArrayBuffer` for all PDFs `<= 25 MB`; `ingestPipeline` uses `file.size > 0 ? file.size : rawBuffer.byteLength` and self-heals legacy `0 B` records.
- `OUTPUT_CAPS` in `config/limits.ts` separates `outputCap` (1500/3500) and `thinkingAllowance` (1024/2048/4096) into `effectiveMaxOutputTokens`; `THINKING_CONFIG_BY_PHASE` sets `thinkingBudget: 0` for Vision/Map/Outline and `1024` for Reduce.
- HTTP 400 maps to non-retryable `ProviderError('invalid_request')` with raw sanitized API message; `generateStructured` falls back from `schema` to `json_fallback` at most once and surfaces both messages if fallback also fails.
- All phases (`vision`, `map`, `outline`, `reduce`) retry `truncated` (`MAX_TOKENS`) once at `1.5x` output cap + `CONCISE_SUFFIX`, and record `thoughtsTokens` in the `usage` ledger.
- `TaskRecord.diagnostics` stores sanitized `TaskDiagnostics` (`httpStatus`, `googleStatus`, `apiMessage`, `fallbackApiMessage`, `finishReason`, `promptTokenCount`, `candidatesTokenCount`, `thoughtsTokenCount`, `model`, `modePath`, `requestChars`).
- Transitioning any task to `pending` (`resetTaskToPending`, `resetPhaseToPending`, `recoverCrashedTasks`) resets `attempts = 0` and clears stale error/retry/diagnostic fields.
- Two model modes (`free` default, `quality`, plus `custom`) persisted in `settingsRepo`; tier-unavailable errors pause the pool immediately without retry.
- `redactApiKey` and `sanitizeDiagnostics` scrub `AIza...`, `key=...`, and known API keys from all errors, diagnostics, and clipboard exports.
## Modules (one line per file: path — key exports)
src/ast/schema.ts — Block, SectionOutput, KnowledgeNode, MapOutput, Outline, toGeminiJsonSchema(schema)
src/ast/ids.ts — newId(), addIds(section)
src/ast/inline.ts — parseInline(text): Run[]
src/ast/latex.ts — latexToUnicode(latex): { text, warnings }
src/config/limits.ts — CHUNK_LIMITS, OUTPUT_CAPS, THINKING_CONFIG_BY_PHASE, REDUCE_LIMITS, CONCURRENCY, CONCURRENCY_BY_MODE, RETRY, CACHE, INGEST_LIMITS
src/config/presets.ts — PRESETS, getPreset(id), PresetId, Density
src/config/models.ts — ModelMode, DEFAULT_MODEL_MODE, MODE_META, pickModelsForMode(models, mode), detectModelMode(cur, models), getConcurrencyForMode(mode)
src/db/db.ts — db, RingkasinDB, recoverCrashedTasks()
src/db/repos/* — projectsRepo, sourcesRepo, pagesRepo, chunksRepo, nodesRepo, outlinesRepo, sectionsRepo, tasksRepo (setStatus, resetPhaseTasks, recordRetry), usageRepo, cachesRepo, settingsRepo
src/ingest/* — parsePdf, renderPdfPageToJpeg, parseDocx, parsePptx, parseTextContent, processImage, cleanSource, dedupParagraphs, chunkSource, routeAndParseFile
src/ai/provider.ts — AIProvider, ProviderError, ProviderErrorKind, TaskDiagnostics, ThinkingConfigInput, redactApiKey, sanitizeDiagnostics
src/ai/gemini.ts — GeminiProvider, TIER_UNAVAILABLE_MESSAGE, mapToProviderError(err, signal?, knownKey?, ctx?), parseRetryAfterMs(raw)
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
src/ai/pipeline/orchestrator.ts — PipelineOrchestrator, defaultOrchestrator, computePreflightEstimate(projectId), regenerateSection(opts), resetTaskToPending(id), resetPhaseToPending(projectId, phase)
src/state/ui.ts — useUIStore (activeTab, isSettingsOpen, loadedModels, ingestNotice)
src/ui/* — TopBar, DropZone, SourceList, PageGrid, AccurateTokenButton, ingestPipeline, PromptPanel, PreflightPanel, PipelinePanel, ResultPreviewPanel, SettingsModal
## Open issues (max 6 lines)
- Full inline block editor and outline drag/merge editor in Hasil tab are scheduled for Stage 5.
## Next
Stage 4: `src/docx/options.ts`, `src/docx/styles.ts`, `src/docx/blocks/*.ts`, `src/docx/compile.ts`, `src/docx/export.ts`
