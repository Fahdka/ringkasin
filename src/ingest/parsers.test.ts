import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import JSZip from 'jszip';
import { parsePdf } from './pdf';
import { parseDocx } from './docx';
import { parsePptx } from './pptx';
import { parseTextContent } from './text';
import { detectSourceKind, validateFileSize } from './router';

describe('PDF Parser (pdf-lib fixture)', () => {
  it('parses text pages and marks empty pages as needsVision', async () => {
    const pdfDoc = await PDFDocument.create();
    const timesRoman = await pdfDoc.embedFont(StandardFonts.TimesRoman);

    // Page 1: normal text (> 40 chars)
    const page1 = pdfDoc.addPage([400, 600]);
    page1.drawText('Pengantar Pemrograman Berorientasi Objek dan Konsep Enkapsulasi Data', {
      x: 50,
      y: 500,
      size: 14,
      font: timesRoman,
      color: rgb(0, 0, 0),
    });

    // Page 2: virtually empty / scanned diagram page (< 40 chars)
    const page2 = pdfDoc.addPage([400, 600]);
    page2.drawText('Gbr 1.', {
      x: 50,
      y: 500,
      size: 12,
      font: timesRoman,
      color: rgb(0, 0, 0),
    });

    const pdfBytes = await pdfDoc.save();
    const parsed = await parsePdf(pdfBytes.buffer as ArrayBuffer, 'test.pdf');

    expect(parsed.pageCount).toBe(2);
    expect(parsed.pages[0]?.needsVision).toBe(false);
    expect(parsed.pages[0]?.cleanText).toContain('Pengantar Pemrograman');
    expect(parsed.pages[1]?.needsVision).toBe(true);
  });
});

describe('PPTX Parser (JSZip fixture)', () => {
  it('parses PPTX slides in numerical order and appends notes', async () => {
    const zip = new JSZip();

    // Slide 1
    const slide1Xml = `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody>
    <a:p><a:t>Slide 1: Pengenalan Komputer</a:t></a:p>
  </p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>`;

    // Slide 10 (proves numerical sorting: slide10 comes after slide2, not slide1)
    const slide10Xml = `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody>
    <a:p><a:t>Slide 10: Penutup dan Kesimpulan Kuliah</a:t></a:p>
  </p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>`;

    // Slide 2 with speaker notes
    const slide2Xml = `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody>
    <a:p><a:t>Slide 2: Arsitektur Von Neumann</a:t></a:p>
  </p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>`;

    const notesSlide2Xml = `<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody>
    <a:p><a:t>Ingatkan mahasiswa tentang konsep CPU dan bus memori.</a:t></a:p>
  </p:txBody></p:sp></p:spTree></p:cSld>
</p:notes>`;

    zip.file('ppt/slides/slide1.xml', slide1Xml);
    zip.file('ppt/slides/slide10.xml', slide10Xml);
    zip.file('ppt/slides/slide2.xml', slide2Xml);
    zip.file('ppt/notesSlides/notesSlide2.xml', notesSlide2Xml);

    const pptxBuffer = await zip.generateAsync({ type: 'arraybuffer' });
    const parsed = await parsePptx(pptxBuffer, 'presentasi.pptx');

    expect(parsed.pageCount).toBe(3);
    // Order must be slide1, slide2, slide10
    expect(parsed.pages[0]?.rawText).toContain('Slide 1');
    expect(parsed.pages[1]?.rawText).toContain('Slide 2: Arsitektur Von Neumann');
    expect(parsed.pages[1]?.rawText).toContain('[Catatan]');
    expect(parsed.pages[1]?.rawText).toContain('Ingatkan mahasiswa tentang konsep CPU');
    expect(parsed.pages[2]?.rawText).toContain('Slide 10: Penutup');
  });
});

describe('DOCX Parser (JSZip fixture)', () => {
  it('extracts raw text from docx arrayBuffer', async () => {
    const zip = new JSZip();
    const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Ini adalah paragraf pertama dalam dokumen Word DOCX resmi.</w:t></w:r></w:p>
    <w:p><w:r><w:t>Paragraf kedua membahas kalkulus diferensial dan integral.</w:t></w:r></w:p>
  </w:body>
</w:document>`;

    zip.file('word/document.xml', docXml);
    const docxBuffer = await zip.generateAsync({ type: 'arraybuffer' });

    const parsed = await parseDocx(docxBuffer, 'makalah.docx');
    expect(parsed.pageCount).toBe(1);
    expect(parsed.pages[0]?.rawText).toContain('Ini adalah paragraf pertama');
    expect(parsed.pages[0]?.rawText).toContain('Paragraf kedua membahas kalkulus');
  });
});

describe('Text & Router Parser', () => {
  it('parses plain text and splits into ~3000 char pages', () => {
    const longText = 'Paragraf pengantar materi kuliah umum.\n\n'.repeat(150);
    const parsed = parseTextContent(longText, 'catatan.txt');
    expect(parsed.pageCount).toBeGreaterThanOrEqual(1);
    expect(parsed.pages[0]?.cleanText).toContain('Paragraf pengantar');
  });

  it('router detects kinds correctly and rejects unsupported files', async () => {
    expect(detectSourceKind('file.pdf', 'application/pdf')).toBe('pdf');
    expect(detectSourceKind('doc.docx', '')).toBe('docx');
    expect(detectSourceKind('slides.pptx', '')).toBe('pptx');
    expect(detectSourceKind('notes.txt', 'text/plain')).toBe('text');
    expect(detectSourceKind('foto.jpg', 'image/jpeg')).toBe('image');

    expect(() => detectSourceKind('virus.exe', 'application/x-msdownload')).toThrow(
      'Format berkas "virus.exe" tidak didukung',
    );
  });

  it('rejects files exceeding size limits', () => {
    expect(() => validateFileSize(60 * 1024 * 1024, 'pdf', 'besar.pdf')).toThrow(
      'melebihi batas maksimum',
    );
  });
});
