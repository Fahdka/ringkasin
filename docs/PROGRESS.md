# Progress

## Tahap selesai

### Tahap 1 — Fondasi

- Proyek Vite + React 19 + TypeScript strict (`noUncheckedIndexedAccess`), Tailwind v4, font bundel (Inter, JetBrains Mono), token warna dan tipografi bagian 9 sebagai CSS variables di `src/index.css`.
- PWA: `vite-plugin-pwa` (manifest "Ringkasin", standalone, `autoUpdate`, precache seluruh aset build). Ikon dibuat oleh `scripts/gen-icons.mjs` (PNG murni lewat `node:zlib`).
- Database Dexie (`src/db`): 11 tabel, tipe, indeks, repo bertipe, `recoverCrashedTasks()`.
- AST (`src/ast`): skema Zod persis bagian 7, `toGeminiJsonSchema`, `addIds`, `parseInline`, `latexToUnicode`.
- `src/lib` (`tokens.ts`, `hash.ts`) dan `src/config` (`limits.ts`, `presets.ts`).
- `App.tsx` minimal ("Fondasi siap").
- Tes Vitest untuk semua modul di atas.

### Tahap 2 — Ingestion Pipeline & UI Sumber

- Modul parser lengkap di `src/ingest/`:
  - `pdf.ts`: Ekstraksi teks per halaman dengan sort Y/X, pembersihan memori `page.cleanup()`, yield event loop tiap 5 halaman, deteksi `needsVision` (<40 karakter), fungsi render ke JPEG canvas (max width 1600px).
  - `docx.ts`: Memakai `mammoth.extractRawText`, 1 halaman logis.
  - `pptx.ts`: Urutan numerik slide (mis. slide1, slide2, slide10), ekstraksi teks paragraf, catatan pembicara di bawah `[Catatan]`.
  - `text.ts`: Parsing teks/markdown UTF-8 dengan split cerdas per ~3.000 karakter pada batas paragraf.
  - `image.ts`: Resize canvas max width 1600px, export JPEG 0.82, filter kontras/grayscale.
  - `router.ts`: Deteksi jenis berkas otomatis, validasi ukuran berkas terhadap batas aman.
- `clean.ts`: 7 aturan pembersihan teks (normalisasi NFKC & hyphen-newline rejoining, drop nomor halaman & angka romawi lone, header/footer berulang >=40%, TOC & dot leaders, drop daftar pustaka, boilerplate slides, build-up slides).
- `dedup.ts`: MinHash 64 permutasi deterministik pada 4-gram kata, ambang Jaccard 0.85, pengecualian paragraf < 8 kata.
- `chunk.ts`: Target 6.000 token (max 8.000, min 800), proteksi pemotongan tabel/kode/langkah bernomor, penanda `[pX]`, hash SHA-256 stabil.
- Basis Data: `PageRecord.image` diubah menyimpan `ArrayBuffer` (bukan Blob) untuk stabilitas persistensi lintas browser/IndexedDB.
- UI Sumber: DropZone responsif dengan dukungan kamera (`capture="environment"`), modal tempel teks, daftar berkas dengan toggle berkas/halaman reaktif tanpa re-parse, badge jenis, ukuran, perkiraan token mono, penghematan %, grid halaman, modal rincian laporan pembersihan, dan tombol hitung akurat.

### Tahap 3 — Mesin AI, Pipeline Map-Reduce, Pengaturan & UI Alur/Prompt

- **Temuan Dokumentasi Resmi `@google/genai` & Gemini API (2026-10-24):**
  - **(a) Structured Output (`generateContent`):** `ai.models.generateContent({ model, contents, config })` menerima `responseMimeType: 'application/json'` dan `responseJsonSchema: object` (hasil `toGeminiJsonSchema`). Opsi lain di `GenerateContentConfig`: `systemInstruction`, `maxOutputTokens`, `temperature`, `cachedContent`, `abortSignal`. Saat `cachedContent` digunakan, `systemInstruction` tidak dikirim ulang karena sudah tersimpan di dalam cache.
  - **(b) `countTokens`:** `ai.models.countTokens({ model, contents })` mengembalikan `{ totalTokens?: number }`.
  - **(c) `models.list` & Filter Model:** `await ai.models.list()` mengembalikan async iterable `Pager<Model>` (atau objek `{ models }`). Setiap model memiliki `name` (prefiks `models/` dinormalisasi), `displayName`, dan `supportedActions` / `supportedGenerationMethods`. Model difilter berdasarkan dukungan `'generateContent'`.
  - **(d) `usageMetadata`:** Terdapat pada `response.usageMetadata` dengan field `promptTokenCount`, `candidatesTokenCount`, dan `cachedContentTokenCount`.
  - **(e) `caches.create` & Batas Minimum Token:** `ai.caches.create({ model, config: { systemInstruction, contents, ttl } })` dan `ai.caches.delete({ name })`. Definisi tipe `@google/genai` tidak mematok konstanta minimum token per model di sisi klien, sementara batas server bervariasi menurut keluarga model (mis. 4.096 atau 32.768 token untuk explicit caching). Oleh karena itu, batas minimum dijadikan konfigurasi (`explicitCacheMinTokens`, default `4096`), dan bila server mengembalikan HTTP 400 soal batas minimum token, angka penolakan tersebut ditangkap serta diingat per model di Dexie (`cacheMinTokensByModel`) lalu otomatis fallback tanpa cache eksplisit. Karena batas input Reduce adalah $\le 12.000$ token, cache eksplisit hampir pasti tidak terpakai pada model yang mensyaratkan batas tinggi (seperti 32.768 token), sehingga *implicit caching* (dengan meletakkan prefiks stabil di awal `parts`) yang berlaku secara efektif.
  - **(f) Kesalahan 429 & `RetryInfo`:** `ApiError` dengan status 429 menyertakan detail `google.rpc.RetryInfo` (`"retryDelay": "16s"`) atau header `Retry-After`. `parseRetryAfterMs` mengekstrak durasi ini ke `ProviderError.retryAfterMs`.
  - **(g) `finishReason`:** `'MAX_TOKENS'` dipetakan ke `ProviderError('truncated')`; `'SAFETY' | 'RECITATION' | 'PROHIBITED_CONTENT' | 'BLOCKLIST' | 'SPII'` atau `promptFeedback.blockReason` dipetakan ke `ProviderError('blocked')`.
- **Provider & Infrastruktur Ketahanan (`src/ai/`):**
  - `provider.ts`, `gemini.ts` (dengan fallback otomatis dari `responseJsonSchema` ke JSON mode + validasi Zod bila skema ditolak runtime dengan HTTP 400), dan `fake.ts` (`FakeProvider` yang dapat diskrip).
  - `retry.ts`: full-jitter exponential backoff (`rng() * min(60s, 2s * 2^attempt)`), menghormati `retryAfterMs`, maks 6 percobaan hanya untuk `rate_limit | server | network`.
  - `pool.ts`: `TaskPool` dengan batas konkurensi ketat (Map 3, Vision 2, Reduce 2, Outline 1), `pause()`, `resume()`, `cancel()` via `AbortController`.
  - `calibrate.ts`: EMA ($\alpha = 0.2$) disimpan ke `settingsRepo` (`tokenCalibration`).
  - `cache.ts`: manajemen cache eksplisit + pencatatan batas minimum token per model di Dexie saat HTTP 400 + fallback transparan.
- **Prompt & Pipeline (`src/ai/prompts/`, `src/ai/pipeline/`):**
  - Seluruh konstanta prompt disalin persis dari `docs/PROMPT_TEXTS.md` (`PROMPT_VERSION = "2026-10-24.1"`), dilengkapi `fillTemplate` dan builder `REDUCE`/`OUTLINE`.
  - `vision.ts`: merender halaman `needsVision`/`visionMarked` dari `source.fileBuffer` (atau `page.image`), menyimpan `image` sebagai `ArrayBuffer` dan `visionText` ke Dexie, lalu memicu `recomputeSourcePipelines`.
  - `map.ts`: kompresi chunk ke `KnowledgeNode[]` dengan kunci cache `chunk.hash + PROMPT_VERSION + mapModel` dan ID node unik per proyek (`${projectId}:${hash12}-${idx}`).
  - `outline.ts`: penyusunan `Outline` beserta rekonsiliasi deterministik (`reconcileOutline`) untuk membuang ID asing/duplikat dan memasukkan node hilang ke seksi terdekat.
  - `reduce.ts`: sintesis per seksi dengan urutan `parts` stabil di awal dan volatil di akhir, *repair loop* maks 2x (`REPAIR_SUFFIX`), retry pemotongan 1x (`CONCISE_SUFFIX`, cap $1{,}5\times$), dan penulisan langsung ke Dexie.
  - `orchestrator.ts`: mesin status task (`pending -> running -> done | error | skipped`), `recoverCrashedTasks()`, jeda otomatis pada `auth`/`quota`, `regenerateSection(sectionId)`, `computePreflightEstimate`, dan pencatatan ledger `usage`.
- **UI Pengaturan, Prompt, Alur, Hasil & Vision PDF Fix:**
  - `SettingsModal.tsx`: pengelolaan API key lokal, "Hapus key", "Muat daftar model" (memilih default terbaru otomatis lewat `pickDefaultModels`), peringatan bila model tidak ada di daftar yang dimuat, "Tes koneksi", bahasa keluaran, toggle pembersih/gambar, dan tema.
  - `PromptPanel.tsx`, `PreflightPanel.tsx`, `PipelinePanel.tsx`, `ResultPreviewPanel.tsx`, serta penyambungan `AccurateTokenButton.tsx` ke `countTokens` dengan pesan inline (tanpa `alert`).
  - `pdf.ts` & `ingestPipeline.ts`: penyalinan `buffer.slice(0)` sebelum dikirim ke worker `pdfjs`, penyimpanan `fileBuffer` pada `SourceRecord` untuk PDF yang memiliki halaman `needsVision`, penanganan `QuotaExceededError`, dan polyfill `Map.prototype.getOrInsertComputed` untuk `pdfjs-dist` v6.
  - Skrip manual opsional `scripts/smoke-gemini.mjs` (`npm run smoke:gemini`).

### Tahap 3B — Perbaikan Hasil Uji API Sungguhan & Dua Mode Model

- **Vision PDF & Penyimpanan `fileBuffer`:**
  - Kegagalan halaman Vision akibat ketiadaan `fileBuffer` maupun `page.image` kini bersifat deterministik (`ProviderError('invalid_output')` — 0 percobaan ulang otomatis) dengan pesan jelas: *"Berkas PDF asli tidak tersimpan. Hapus lalu unggah ulang berkas ini, atau matikan halaman ini."*
  - Baris task Vision yang gagal menyediakan tombol **"Matikan halaman ini"** (`disableVisionPageAndSkipTask`) yang menonaktifkan halaman, mengubah task menjadi `skipped`, dan menghitung ulang chunk sumber.
  - Kegagalan halaman Vision tidak lagi memblokir fase Map, Outline, dan Reduce untuk halaman/sumber lain; akhir fase menampilkan ringkasan halaman Vision yang dilewati (`visionSkippedSummary`).
  - `ingestFile` kini menyimpan `fileBuffer` untuk **semua** PDF berukuran hingga `INGEST_LIMITS.maxStoredPdfBufferBytes` (default 25 MB di `src/config/limits.ts`) agar halaman yang ditandai pengguna belakangan tetap dapat dirender setelah refresh. Untuk PDF > 25 MB, `fileBuffer` tidak disimpan dan pemberitahuan ditampilkan di UI.
  - Layar Pengaturan menampilkan estimasi pemakaian penyimpanan (`navigator.storage.estimate` bila tersedia) beserta tombol **"Hapus data berkas asli"** (`sourcesRepo.clearAllFileBuffers()`).
- **Label Task Terbaca Manusia & Transparansi Retry di Tab Alur:**
  - Label task menampilkan `"Vision, hal. 20 (nama-berkas.pdf)"`, `"Map, chunk N (hal. a-b)"`, `"Outline"`, dan `"Reduce, <judul seksi>"`; ID mentah (`refId`) hanya ditampilkan sebagai atribut `title`/tooltip.
  - Untuk task dengan `attempts > 1`, baris task menampilkan alasan kegagalan terakhir (`lastErrorKind`, status HTTP bila ada, dan pesan ringkas yang sudah disanitasi) serta hitung mundur menunggu percobaan berikutnya (`retryUntil`).
- **Mode Gratis (`free`, default), Mode Kualitas (`quality`), dan Status Kustom (`custom`):**
  - Kontrol segmented di atas pemilihan model pada Pengaturan (`src/config/models.ts` & `src/config/limits.ts`), disimpan di `settingsRepo` (`modelMode`).
  - **Mode Gratis:** Map & Vision memilih model `flash-lite` terbaru dari daftar akun (fallback `flash` terbaru); Outline & Reduce memilih model `flash` terbaru (**bukan** `pro`). Konkurensi: Map 2, Vision 1, Outline 1, Reduce 1.
  - **Mode Kualitas:** Map & Vision memilih model `flash` terbaru; Outline & Reduce memilih model `pro`/flagship terbaru dari daftar akun. Konkurensi: Map 3, Vision 2, Outline 1, Reduce 2.
  - **Kustom:** Aktif otomatis bila pengguna mengubah ID model secara manual di luar pilihan mode.
  - Panel Pre-flight menampilkan badge mode aktif beserta kolom model untuk setiap fase.
  - Kesalahan model tidak tersedia di tier gratis (`limit: 0`, izin ditolak untuk tier, atau pesan *"not available on the free tier"*) dipetakan ke `ProviderError('quota', TIER_UNAVAILABLE_MESSAGE)` tanpa retry dan langsung menjeda pool dengan pesan: *"Model ini tidak tersedia di tier gratis. Ganti ke Mode Gratis atau aktifkan billing di AI Studio."*
- **Keamanan & Sanitasi API Key:**
  - `redactApiKey` menyensor pola `AIza...`, parameter `key=...`/`api_key=...`, dan nilai API key aktif dari seluruh pesan `ProviderError`, `task.error`, dan metadata retry sebelum disimpan ke Dexie atau ditampilkan di UI.

### Tahap 3C — Diagnosis & Perbaikan Error API Sungguhan

- **Temuan Tipe SDK `@google/genai` (2026-10-24) untuk Thinking & Usage:**
  - `GenerateContentConfig` (`node_modules/@google/genai/dist/genai.d.ts:6242`) memiliki field opsional `thinkingConfig?: ThinkingConfig`.
  - `ThinkingConfig` (`genai.d.ts:15984`) mendukung `includeThoughts?: boolean`, `thinkingBudget?: number` (`0` = DISABLED, `-1` = AUTOMATIC), dan `thinkingLevel?: ThinkingLevel` (`MINIMAL | LOW | MEDIUM | HIGH`).
  - `GenerateContentResponseUsageMetadata` (`genai.d.ts:6474, 18515`) menyediakan `thoughtsTokenCount?: number` yang dijumlahkan ke dalam `totalTokenCount` dan memotong jatah `maxOutputTokens`.
- **Diagnosis Hasil Uji Pengguna (HTTP 400 Ganda, `MAX_TOKENS` pada Input 1.100 Token, & Badge `"percobaan #2"`):**
  1. **Mengapa muncul dua HTTP 400 di Console lalu `MAX_TOKENS` pada chunk 1?**
     - Dalam panggilan `GeminiProvider.generateStructured`, percobaan pertama (`modePath = 'schema'`) mengirim `responseJsonSchema: req.jsonSchema`. Ketika endpoint menolak `responseJsonSchema` dengan HTTP 400 (`INVALID_ARGUMENT`), `isSchemaRejectionError` menangkap error tersebut dan langsung menjalankan fallback satu kali (`modePath = 'json_fallback'`, tanpa `responseJsonSchema`). Karena pada Mode Gratis konkurensi Map adalah `2` dan terdapat 2 chunk (atau bila satu chunk gagal di skema lalu dicoba ulang), browser console mencatat dua respons HTTP 400 dari endpoint `:generateContent`.
     - Pada panggilan fallback JSON yang berhasil masuk (HTTP 200), model keluarga Gemini 2.5/3.x menyalakan *thinking* secara default (`thinkingBudget: -1`) dan membebankan `thoughtsTokenCount` terhadap `maxOutputTokens` (`1.500`). Akibatnya, kuota 1.500 token habis dipakai oleh token berpikir internal (`thoughtsTokenCount`) sebelum JSON `MapOutput` selesai ditulis, sehingga kandidat berhenti dengan `finishReason === 'MAX_TOKENS'`.
  2. **Mengapa muncul `"percobaan #2, Gangguan sementara"` dan mengapa chunk 2 (`Menunggu`) juga menampilkan `"percobaan #2"`?**
     - Sebelum Tahap 3C, `tasksRepo.setStatus(id, 'pending')` tidak mereset `attempts` ke `0`, sehingga percobaan dari eksekusi sebelumnya terbawa (`attempts = 2`). Selain itu, `PipelinePanel.tsx` sebelumnya menampilkan badge `(percobaan #${task.attempts})` meskipun status task masih `'pending'`, dan menggunakan string fallback `'Gangguan sementara'` ketika `lastErrorKind` kosong.
- **Perbaikan yang Diterapkan:**
  1. **Diagnostik Teknis Tersanitasi per Task (`TaskDiagnostics`):** Menyimpan `httpStatus`, `googleStatus`, `apiMessage`, `fallbackApiMessage`, `finishReason`, `promptTokenCount`, `candidatesTokenCount`, `thoughtsTokenCount`, `model`, `modePath` (`schema | json_fallback | text`), dan `requestChars` pada `ProviderError` serta `TaskRecord.diagnostics`. Ditampilkan melalui panel lipat **"Detail teknis"** pada baris task gagal lengkap dengan tombol **"Salin detail"** (seluruh key `AIza...` disensor lewat `redactApiKey` & `sanitizeDiagnostics`).
  2. **Klasifikasi HTTP 400 (`invalid_request`) & Fallback Skema Satu Kali:** HTTP 400 kini dipetakan ke `ProviderError('invalid_request')` (tidak di-retry oleh `withRetry`, tidak memicu *repair loop* Zod, dan tidak dilabeli *"Gangguan sementara"*). Fallback dari skema ke JSON mode dijalankan paling banyak satu kali; bila fallback juga gagal HTTP 400, eksekusi berhenti dan menampilkan kedua pesan (`Jalur skema` + `Jalur fallback JSON`). Label *"Gangguan sementara"* dibatasi hanya untuk 5xx (`server`) dan kegagalan jaringan (`network`).
  3. **Pemisahan `outputCap` + `thinkingAllowance`, `thinkingConfig` per Fase, & Retry Pemotongan 1,5x:** Di `src/config/limits.ts`, `OUTPUT_CAPS` memisahkan `outputCap` (`1.500` untuk Vision/Map/Outline; `3.500` untuk Reduce) dan `thinkingAllowance` (`1.024` untuk Vision; `2.048` untuk Map/Outline; `4.096` untuk Reduce) menjadi `effectiveMaxOutputTokens` (`2.524` Vision, `3.548` Map/Outline, `7.596` Reduce). `THINKING_CONFIG_BY_PHASE` mengirim `{ thinkingBudget: 0 }` untuk Vision, Map, dan Outline, serta `{ thinkingBudget: 1024 }` untuk Reduce (dengan fallback otomatis tanpa `thinkingConfig` bila model menolak parameter tersebut dengan HTTP 400). Seluruh fase kini memiliki retry pemotongan 1x dengan cap $1{,}5\times$ dan mencatat `thoughtsTokens` ke tabel `usage`.
  4. **Reset Counter & Tombol "Ulangi fase ini":** Transisi ke `pending` (`resetTaskToPending`, `resetPhaseToPending`, dan `recoverCrashedTasks`) mereset `attempts = 0` dan membersihkan seluruh state error/diagnostik lama. Badge retry tidak pernah ditampilkan pada task berstatus `pending`. Setiap kartu fase di tab Alur dilengkapi tombol **"Ulangi fase ini"**.
  5. **Pemeriksaan Ukuran Berkas `"0 B"`:** Pada `ingestPipeline.ts`, `fileSize` kini mengecek `file.size > 0` sebelum fallback ke `rawBuffer.byteLength` (menangani objek berkas dengan `size: 0`), dan `recomputeSourcePipelines` memulihkan `sizeBytes` secara otomatis dari `fileBuffer.byteLength` atau panjang halaman bila mendapati baris lama bernilai `0`.

### Tahap 3D — Diagnosis Empiris & Adaptasi Parameter per Model

- **Latar Belakang Bukti Uji Pengguna (`gemini-3.5-flash-lite`):**
  - Setelah penambahan `thinkingConfig: { thinkingBudget: 0 }` pada Tahap 3C, baik jalur skema (`responseJsonSchema`) maupun jalur fallback JSON (`responseMimeType: 'application/json'`) mengembalikan HTTP 400 generik (`"Request contains an invalid argument.", status: "INVALID_ARGUMENT"`) tanpa petunjuk field. Pada implementasi 3C sebelumnya, fallback ke tanpa `thinkingConfig` hanya dijalankan di cabang skema ketika skema tetap disertakan, sehingga bila model menolak baik `responseJsonSchema` maupun `thinkingConfig` secara terpisah, kombinasi bersih (`JSON mode` tanpa `thinkingConfig`) tidak pernah dicoba.
- **Perbaikan yang Diterapkan:**
  1. **Alat Diagnosa Empiris (`src/ai/diagnose.ts` & `src/ui/settings/ApiDiagnosticsPanel.tsx`):** Menambahkan tombol **"Diagnosa API"** di modal Pengaturan dengan pemilih model (default: `mapModel`) dan dialog konfirmasi (*"Mengirim sekitar 12 permintaan kecil ke model terpilih"*). Menjalankan 12 probe berurutan dengan jeda 1,5 detik (`1500 ms`) melalui `GeminiProvider.executeRawProbe` (jalur kode SDK, inspeksi respons, dan pemetaan error yang identik dengan produksi):
     - `P1`: Teks polos tanpa `config`.
     - `P2`: `+ systemInstruction`.
     - `P3`: `+ temperature (0.1)` & `maxOutputTokens (3548)`.
     - `P4`: `+ responseMimeType: 'application/json'` tanpa skema.
     - `P5`: `+ responseJsonSchema` skema kecil (`{ type: 'object', properties: { a: { type: 'string' } }, required: ['a'] }`).
     - `P6`: `+ responseJsonSchema` skema `MapOutput` asli (`toGeminiJsonSchema(MapOutput)`).
     - `P7a–P7e`: Varian thinking di atas baseline P3 satu per satu: tanpa `thinkingConfig` (`P7a`), `{ thinkingBudget: 0 }` (`P7b`), `{ thinkingBudget: 1024 }` (`P7c`), `{ thinkingLevel: 'MINIMAL' }` (`P7d`), dan `{ thinkingLevel: 'LOW' }` (`P7e`).
     - `P8`: Panggilan Map nyata (`MAP_SYSTEM`, `MapOutput`, sampel teks pendek) memakai konfigurasi terbaik (`bestConfig`) yang lolos dari P1–P7.
     - Menampilkan tabel hasil (`Probe`, `Parameter`, `Hasil` termasuk status HTTP + pesan API + `error.details` tersanitasi, `finishReason`, `Token in/out/think`, `Durasi`) serta tombol **"Salin hasil"** bebas API key.
  2. **Profil Kemampuan per Model (`ModelCapabilityProfile` di Dexie `settings`):** Menyimpan `modelCapabilities[model] = { supportsJsonSchema, supportsThinkingBudgetZero, supportsThinkingBudget, supportsThinkingLevel, bestConfig, checkedAt }` di IndexedDB (`settingsRepo.getModelCapability` / `setModelCapability`) serta cache memori runtime di `gemini.ts`. `GeminiProvider` membaca profil ini sebelum memanggil API agar tidak mengirim parameter yang sudah terbukti ditolak.
  3. **Tangga Fallback Runtime 4 Langkah (`GeminiProvider.generateStructured`):** Saat profil belum ada atau belum lengkap, `generateStructured` menjalankan maksimal 4 percobaan berurutan hanya jika langkah sebelumnya gagal dengan HTTP 400 (`invalid_request`):
     - `(a)` `a_schema_thinking`: `responseJsonSchema + thinkingConfig` fase.
     - `(b)` `b_schema_no_thinking`: `responseJsonSchema` tanpa `thinkingConfig`.
     - `(c)` `c_json_thinking`: `responseMimeType: 'application/json'` + `thinkingConfig` fase.
     - `(d)` `d_json_no_thinking`: `responseMimeType: 'application/json'` tanpa `thinkingConfig`.
     - Varian yang berhasil langsung disimpan ke `modelCapabilities[model]` sehingga panggilan berikutnya langsung memakai varian tersebut tanpa membuang kuota percobaan 400. Bila keempat varian gagal HTTP 400, eksekusi berhenti sebagai `invalid_request` dan menggabungkan keempat pesan beserta daftar `attemptedVariants` di `diagnostics`.
  4. **Adaptasi Jalur Vision (`generateText`) & Outline/Reduce:** `generateText` memeriksa `modelCapabilities[model]` sebelum menyertakan `thinkingConfig` dan otomatis jatuh ke tanpa `thinkingConfig` (`b_text_no_thinking`) bila mendapat HTTP 400, lalu menyimpan `supportsThinkingBudgetZero = false` ke profil model. Outline dan Reduce memakai `generateStructured` dengan logika profil yang sama (termasuk menjaga `thinkingBudget: 1024` pada Reduce apabila `supportsThinkingBudget === true` meskipun `supportsThinkingBudgetZero === false`).
  5. **Ekstraksi `error.details` & Tampilan Varian di "Detail teknis":** Menambahkan `extractErrorDetails` di `src/ai/gemini.ts` untuk mengekstrak dan mensanitasi array `error.details` (seperti `BadRequest.fieldViolations` atau `ErrorInfo`) dari respons error Google, serta menampilkan `Varian parameter` (`sentParams`), `Varian yang dicoba` (`attemptedVariants`), dan `error.details` di panel **"Detail teknis"** (`src/ui/pipeline/PipelinePanel.tsx`).

## Keputusan

- **Jalur Skema vs Fallback Tangga 4 Langkah:** `GeminiProvider.generateStructured` memprioritaskan kombinasi berdasarkan profil kemampuan model (`modelCapabilities[model]`), atau menjalankan tangga 4 langkah `(a) -> (b) -> (c) -> (d)` pada HTTP 400 dan mengingat varian pemenang untuk model tersebut.
- **Pemilihan Model Dinamis:** Konstanta di `src/config/models.ts` (`FALLBACK_MAP_MODEL`, `FALLBACK_REDUCE_MODEL`) diberi label belum terverifikasi dan hanya dipakai sebagai fallback awal. Saat pengguna menekan "Muat daftar model", `pickDefaultModels` memilih versi tertinggi dari keluarga `flash`/`lite` untuk Map/Vision dan `pro` untuk Outline/Reduce, serta menampilkan peringatan bila model terpilih tidak ada di daftar akun.
- **ID Node Unik Lintas Proyek:** Primary key `NodeRecord.id` menggunakan format `${projectId}:${chunkHash.slice(0, 12)}-${idx}` sehingga dua proyek yang berbagi chunk identik tetap mendapat manfaat *cache hit* Map tanpa saling menimpa baris di tabel `nodes`.

## Belum Teruji dengan API Sungguhan

- Seluruh 223 pengujian unit dan integrasi (25 berkas tes) dijalankan menggunakan `FakeProvider`, klien SDK palsu, dan `fake-indexeddb` tanpa panggilan jaringan sesuai aturan proyek.
- Panggilan jaringan nyata ke endpoint Google Gemini (`generateContent`, `countTokens`, `models.list`, `caches.create`) serta eksekusi langsung fitur **"Diagnosa API"** terhadap `gemini-3.5-flash-lite` / `gemini-3.8-flash` belum dijalankan di lingkungan tes otomatis; pengguna dapat langsung menjalankannya dari tombol **Pengaturan -> Diagnosa API**.

## Langkah berikutnya

Tahap 4: Kompiler DOCX deterministik (`src/docx/compile.ts`, `styles.ts`, `blocks/*.ts`, `options.ts`, `export.ts`) beserta validasi XML menggunakan `jszip` dan `fast-xml-parser`.
