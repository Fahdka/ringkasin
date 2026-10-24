import { describe, expect, it } from 'vitest';
import {
  cleanSource,
  dropBibliographyFromPages,
  dropPageNumbers,
  dropTableOfContents,
  findRepeatedHeadersFooters,
  isBoilerplatePage,
  isBuildUpSlide,
  isPageNumberLine,
  normalizeText,
  removeRepeatedLines,
} from './clean';

describe('normalizeText', () => {
  it('normalizes NFKC, converts CRLF, collapses whitespace and blank lines', () => {
    const raw = 'Halo\r\n\r\n\r\n\r\ndunia   ini\t\tcontoh.\u200B';
    const norm = normalizeText(raw);
    expect(norm).toBe('Halo\n\ndunia ini contoh.');
  });

  it('rejoins words hyphenated across line breaks', () => {
    const raw = 'pemro-\ngraman web dan algo-\nritma komputasi';
    expect(normalizeText(raw)).toBe('pemrograman web dan algoritma komputasi');
  });

  it('preserves legit hyphens like lists or compound words without newline', () => {
    const raw = 'e-mail dan - poin satu';
    expect(normalizeText(raw)).toBe('e-mail dan - poin satu');
  });
});

describe('dropPageNumbers', () => {
  it('identifies standard and Indonesian page number patterns', () => {
    expect(isPageNumberLine('12')).toBe(true);
    expect(isPageNumberLine('Page 4 of 20')).toBe(true);
    expect(isPageNumberLine('Halaman 5 dari 10')).toBe(true);
    expect(isPageNumberLine('hlm. 42')).toBe(true);
    expect(isPageNumberLine('XIV')).toBe(true);
    expect(isPageNumberLine('iv')).toBe(true);
  });

  it('does not drop numbers inside sentences or formulas', () => {
    expect(isPageNumberLine('E = mc^2')).toBe(false);
    expect(isPageNumberLine('Tahun 2024 adalah tahun kabisat')).toBe(false);
    expect(isPageNumberLine('Bab 1')).toBe(false);
  });

  it('removes page number lines from text', () => {
    const text = 'Pendahuluan\n12\nIsi materi bab satu.\nPage 1 of 5\nAkhir halaman.';
    const res = dropPageNumbers(text);
    expect(res.removedCount).toBe(2);
    expect(res.text).toBe('Pendahuluan\nIsi materi bab satu.\nAkhir halaman.');
  });
});

describe('repeated header/footer removal', () => {
  it('detects lines appearing on >= 40% of pages in header/footer zones', () => {
    const pages = [
      'Universitas Terbuka - FST 2024\nMateri Bab 1\nCatatan kaki',
      'Universitas Terbuka - FST 2024\nMateri Bab 2\nCatatan kaki',
      'Universitas Terbuka - FST 2024\nMateri Bab 3\nCatatan penutup',
      'Judul Khusus\nMateri Bab 4\nCatatan lain',
      'Universitas Terbuka - FST 2024\nMateri Bab 5\nCatatan kaki',
    ];

    const repeated = findRepeatedHeadersFooters(pages);
    // Line 'Universitas Terbuka - FST 2024' normalized with digits -> '#'
    expect(repeated.size).toBeGreaterThanOrEqual(1);

    const res = removeRepeatedLines(pages[0]!, repeated);
    expect(res.removedCount).toBeGreaterThanOrEqual(1);
    expect(res.text).not.toContain('Universitas Terbuka');
  });

  it('does nothing when total pages < 3', () => {
    const pages = ['Header 1\nIsi', 'Header 1\nIsi'];
    expect(findRepeatedHeadersFooters(pages).size).toBe(0);
  });
});

describe('dropTableOfContents', () => {
  it('drops dot leader lines and TOC blocks', () => {
    const text = `
Pengantar
Daftar Isi
Bab 1 Pengantar ............... 1
Bab 2 Teori ................... 15
Bab 3 Penutup ................. 30

Bab 1 Pengantar
Ini adalah isi materi sesungguhnya.
`;
    const res = dropTableOfContents(text.trim());
    expect(res.removedCount).toBeGreaterThanOrEqual(4);
    expect(res.text).not.toContain('Daftar Isi');
    expect(res.text).not.toContain('...............');
    expect(res.text).toContain('Ini adalah isi materi sesungguhnya.');
  });
});

describe('dropBibliographyFromPages', () => {
  it('drops everything from bibliography heading to end of source', () => {
    const pages = [
      'Materi Bab 1',
      'Materi Bab 2\nDaftar Pustaka\n1. Buku A, 2020\n2. Buku B, 2022',
      'Lampiran Daftar Pustaka lanjutan\n3. Buku C, 2023',
    ];

    const { pagesText, removedLineCount } = dropBibliographyFromPages(pages);
    expect(removedLineCount).toBeGreaterThan(0);
    expect(pagesText[0]).toBe('Materi Bab 1');
    expect(pagesText[1]).toContain('Materi Bab 2');
    expect(pagesText[1]).not.toContain('Buku A');
    expect(pagesText[2]).toBe('');
  });

  it('does not drop legitimate mentions of references in text', () => {
    const pages = ['Menurut referensi yang kami gunakan, teori ini valid.'];
    const { pagesText, removedLineCount } = dropBibliographyFromPages(pages);
    expect(removedLineCount).toBe(0);
    expect(pagesText[0]).toContain('Menurut referensi');
  });
});

describe('boilerplate and build-up slides', () => {
  it('identifies boilerplate thank you / agenda slides', () => {
    expect(isBoilerplatePage('Terima Kasih!\nAda pertanyaan?')).toBe(true);
    expect(isBoilerplatePage('Thank you for your attention\nQ&A Session')).toBe(true);
    expect(isBoilerplatePage('Agenda Perkuliahan:\n1. Pengenalan\n2. Diskusi')).toBe(true);
    // Real content with many words is not boilerplate
    expect(
      isBoilerplatePage(
        'Terima kasih atas perhatian Anda. Namun berikut adalah ringkasan penting berisi lebih dari dua puluh lima kata materi kuliah mendalam yang wajib dipahami oleh setiap mahasiswa.',
      ),
    ).toBe(false);
  });

  it('identifies build-up cumulative slides', () => {
    const slideA = 'Definisi Algoritma\n1. Memiliki input\n2. Memiliki output';
    const slideB = 'Definisi Algoritma\n1. Memiliki input\n2. Memiliki output\n3. Terbatas (finite)';
    expect(isBuildUpSlide(slideA, slideB)).toBe(true);
  });
});

describe('cleanSource overall', () => {
  it('cleans a full multi-page source and generates savings report', () => {
    const rawPages = [
      { index: 1, text: 'Modul Basis Data\nUniversitas X #1\n1\nIsi materi modul.' },
      { index: 2, text: 'Modul Basis Data\nUniversitas X #2\n2\nLanjutan pembahasan.' },
      { index: 3, text: 'Modul Basis Data\nUniversitas X #3\n3\nTerima kasih\nQuestions?' },
    ];

    const result = cleanSource(rawPages);
    expect(result.pages).toHaveLength(3);
    expect(result.report.removedPageNumbers).toBeGreaterThan(0);
    expect(result.pages[2]?.dropped).toBe(true);
    expect(result.cleanTokens).toBeLessThan(result.rawTokens);
  });
});

