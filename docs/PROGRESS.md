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

## Keputusan

- `PageRecord.image` disimpan sebagai `ArrayBuffer` agar round-trip IndexedDB stabil dan lolos uji tanpa bug serialisasi Blob di lingkungan uji.
- `pdfjs-dist` v6 di lingkungan Node/test memerlukan polyfill `Uint8Array.prototype.toHex` yang disediakan di `src/test-setup.ts`.
- Recomputing cleaning/dedup/chunking bersifat reaktif saat toggle halaman atau berkas diubah, tanpa perlu membaca atau mengurai ulang berkas sumber dari awal.

## Masalah terbuka

- Pengujian Web Worker terisolasi untuk PDF 100+ halaman ditunda hingga tersedia fixture PDF ratusan halaman pada tahap integrasi.
- Komponen `AccurateTokenButton` telah disiapkan dan akan dihubungkan ke `countTokens` dari AIProvider di Tahap 3.

## Langkah berikutnya

Tahap 3: AI Provider interface (`ai/provider.ts`), implementasi `FakeProvider` untuk unit testing pipeline tanpa jaringan, `GeminiProvider` (@google/genai), pool konkurensi (`pool.ts`), retry & backoff (`retry.ts`), kalibrasi token (`calibrate.ts`), dan cache (`cache.ts`).
