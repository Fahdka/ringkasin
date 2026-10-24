# STATE (updated: stage 1, 2026-10-24)
## Status
typecheck ok | lint ok | tests: 8/129 pass | build ok | placeholders: none
## Decisions that affect later stages (max 8 lines)
- typecheck uses two tsconfigs (app & node) via project references.
- latexToUnicode returns { runs: MathRun[], text: string, warnings: string[] } for Stage 4 DOCX compiler.
- parseInline returns Run[] with MathRun styling preserved and unclosed markers left literal.
- toGeminiJsonSchema strips keywords not supported by Gemini responseJsonSchema (verified 2026-10-24).
- Blob persistence in Dexie pages table not verified in fake-indexeddb environment (defer to Stage 2 browser checks).
- ESLint + typescript-eslint used instead of oxlint per AGENTS.md locked stack.
- Space after LaTeX command preserved so expressions like \sin x and a \leq b stay legible.
## Modules (one line per file: path — key exports)
src/ast/schema.ts — Block, SectionOutput, KnowledgeNode, MapOutput, Outline, toGeminiJsonSchema(schema)
src/ast/ids.ts — newId(), addIds(section: SectionOutput): StoredSection
src/ast/inline.ts — parseInline(source), parseInlineWithWarnings(source)
src/ast/latex.ts — latexToUnicode(latex), runsToPlainText(runs)
src/config/limits.ts — CHUNK_LIMITS, OUTPUT_CAPS, REDUCE_LIMITS, CONCURRENCY, RETRY, CACHE, INGEST_LIMITS, CLEAN_LIMITS, DEDUP_LIMITS
src/config/presets.ts — PRESETS, getPreset(id: PresetId)
src/db/db.ts — RingkasinDB, db, recoverCrashedTasks(db?)
src/db/types.ts — ProjectRecord, SourceRecord, PageRecord, ChunkRecord, NodeRecord, OutlineRecord, SectionRecord, TaskRecord, UsageRecord, CacheRecord, SettingsValues
src/db/repos/* — one repo per table (projects, sources, pages, chunks, nodes, outlines, sections, tasks, usage, caches, settings); see src/db/repos/index.ts
src/lib/hash.ts — sha256Hex(text: string): Promise<string>
src/lib/tokens.ts — estimateTokens(text, calibration?), updateCalibration(prev, actual, est, alpha?), countTokenFeatures(text)
## Open issues (max 6 lines)
- Blob storage verification in IndexedDB needs real browser test in Stage 2.
- Web-rendered docs at ai.google.dev unreadable via curl/script; schema based on @google/genai d.ts.
## Next
Stage 2: src/ingest/clean.ts & src/ingest/chunk.ts
