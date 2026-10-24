# STATE (updated: stage 2 bugfix, 2026-10-24)
## Status
typecheck ok | lint ok | tests: 13/163 pass | build ok | placeholders: none
## Decisions that affect later stages (max 8 lines)
- PageRecord image stored as ArrayBuffer instead of Blob to avoid IndexedDB serialization/cloning failures.
- File sizes captured prior to PDF parsing because pdfjs-dist transfers/detaches ArrayBuffers in worker threads.
- File list items use 2-line layout (title top, metadata bottom) to avoid truncation in 320px sidebar.
- Source rows display savings percent "−N%" or "0%" when no savings.
- cleanSource returns exact CleaningReport; dedup uses MinHash 64 permutations deterministically.
- chunkSource splits safe blocks without breaking markdown tables, code, or numbered lists.
- Recomputing cleaning/dedup/chunking is reactive on page/source toggles without re-parsing files.
## Modules (one line per file: path — key exports)
src/ingest/clean.ts — cleanSource(rawPages, options?), normalizeText(text), isPageNumberLine(line), isBoilerplatePage(text)
src/ingest/dedup.ts — dedupParagraphs(items), computeMinHashSignature(shingles), estimateJaccard(sigA, sigB)
src/ingest/chunk.ts — chunkSource(input: ChunkSourceInput): Promise<ChunkRecord[]>
src/ingest/router.ts — routeAndParseFile(buffer, fileName, mimeType, options?), detectSourceKind(name, mime)
src/ingest/pdf.ts — parsePdf(buffer, name, onProgress?), renderPdfPageToJpeg(buffer, pageIndex)
src/ingest/docx.ts — parseDocx(buffer, fileName): Promise<ParsedDocument>
src/ingest/pptx.ts — parsePptx(buffer, fileName): Promise<ParsedDocument>
src/ingest/text.ts — parseTextContent(raw, fileName): ParsedDocument
src/ingest/image.ts — processImage(buffer, fileName, mime, options?): Promise<{ document, jpegBuffer }>
src/lib/format.ts — formatBytes(bytes), formatPercent(val), formatNumber(n)
src/lib/platform.ts — isMobile(), canShareFiles()
src/state/ui.ts — useUIStore
src/ui/sources/* — DropZone, PasteTextModal, SourceList, PageGrid, CleanReportModal, AccurateTokenButton, ingestPipeline
## Open issues (max 6 lines)
- Web worker parsing benchmark for 100+ page PDF deferred until actual massive sample provided.
- AccurateTokenButton awaits AIProvider connection in Stage 3.
## Next
Stage 3: AI Provider interface, FakeProvider, GeminiProvider (@google/genai), retry & pool
