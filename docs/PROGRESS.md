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

## Keputusan

- `latexToUnicode` mengembalikan `{ runs, text, warnings }`. `runs` (`MathRun[]` dengan `bold`, `italic`, `sup`, `sub`) dipakai kompiler DOCX Tahap 4. `text` adalah string datar cadangan: sup/sub dirender dengan karakter Unicode bila semua karakternya punya padanan, jika tidak menjadi `^(..)` / `_(..)`.
- `parseInline` mengembalikan `Run[]`. `parseInlineWithWarnings` juga mengembalikan warning LaTeX untuk daftar peringatan di UI ekspor.
- Spasi setelah perintah LaTeX dipertahankan (tidak mengikuti aturan LaTeX yang membuangnya) agar `\sin x` dan `a \leq b` tetap terbaca.
- `toGeminiJsonSchema` memakai allowlist keyword dari doc comment `responseJsonSchema` di `@google/genai` 2.31.0 (diverifikasi 2026-10-24). `const` ditulis ulang menjadi `enum` satu nilai. `minLength`, `maxLength`, `pattern` dibuang; batas panjang tetap ditegakkan oleh Zod dan repair loop.
- Template Vite memakai oxlint; diganti eslint + typescript-eslint sesuai AGENTS.md bagian 3.
- `typecheck` memeriksa `tsconfig.app.json` dan `tsconfig.node.json` secara terpisah karena root memakai project references.
- `.env` dan `.env.*` masuk `.gitignore` (kecuali `.env.example`).
- Tidak ada peer dependency conflict; `--force` tidak dipakai.
- Dua install script paket (`@google/genai` preinstall no-op, `protobufjs` postinstall) diblokir npm 12 dan tidak disetujui; build dan tes berjalan normal tanpanya.

## Masalah terbuka

- Persistensi `Blob` di tabel `pages` tidak dapat diverifikasi dengan `fake-indexeddb` di bawah happy-dom (Blob tidak ikut tersimpan). Perlu dicek di browser sungguhan pada Tahap 2.
- Halaman dokumentasi structured output di ai.google.dev dirender di sisi klien dan tidak bisa dibaca programatis. Daftar keyword didasarkan pada type definitions SDK terpasang.
- `parseInline` memperlakukan `**` yang tidak tertutup sebagai teks literal dan tidak jatuh ke italic; perilaku untuk input ambigu seperti `**a\**` belum didefinisikan secara spesifik.

## Langkah berikutnya

Tahap 2: ingestion (`src/ingest`: parser PDF, DOCX, PPTX, teks, gambar; `clean.ts`, `dedup.ts`, `chunk.ts`, `router.ts`) dengan tes. Mulai dari `clean.ts` dan `chunk.ts` karena paling bergantung pada `lib/tokens.ts`.

