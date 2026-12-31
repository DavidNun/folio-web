const fs = require('node:fs');
const path = require('node:path');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const config = require('./config');

function wrapLines(text, font, size, maxWidth) {
  const words = String(text || '').split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function sanitizeWinAnsi(str) {
  return String(str || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, ' ');
}

async function createSamplePdf({ outputPath, title, author, pages }) {
  const doc = await PDFDocument.create();
  const fontBold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const fontBody = await doc.embedFont(StandardFonts.TimesRoman);
  const fontSans = await doc.embedFont(StandardFonts.Helvetica);

  doc.setTitle(sanitizeWinAnsi(title));
  doc.setAuthor(sanitizeWinAnsi(author));

  pages.forEach((p, idx) => {
    const page = doc.addPage([595, 842]); // A4
    const { width, height } = page.getSize();

    // Subtle warm paper background
    page.drawRectangle({
      x: 0, y: 0, width, height,
      color: rgb(0.99, 0.985, 0.97)
    });

    // Running header
    page.drawText(sanitizeWinAnsi(title).toUpperCase(), {
      x: 64, y: height - 54, size: 9, font: fontSans, color: rgb(0.45, 0.43, 0.40)
    });
    page.drawText(sanitizeWinAnsi(author), {
      x: width - 64 - fontSans.widthOfTextAtSize(sanitizeWinAnsi(author), 9),
      y: height - 54, size: 9, font: fontSans, color: rgb(0.45, 0.43, 0.40)
    });
    page.drawLine({
      start: { x: 64, y: height - 66 },
      end: { x: width - 64, y: height - 66 },
      thickness: 0.7,
      color: rgb(0.84, 0.82, 0.78)
    });

    // Heading
    let y = height - 118;
    const hLines = wrapLines(sanitizeWinAnsi(p.heading), fontBold, 22, width - 128);
    for (const hl of hLines) {
      page.drawText(hl, { x: 64, y, size: 22, font: fontBold, color: rgb(0.12, 0.12, 0.11) });
      y -= 30;
    }
    y -= 14;

    // Body paragraphs
    for (const para of p.paragraphs) {
      const bLines = wrapLines(sanitizeWinAnsi(para), fontBody, 14, width - 128);
      for (const bl of bLines) {
        page.drawText(bl, { x: 64, y, size: 14, font: fontBody, color: rgb(0.18, 0.17, 0.16) });
        y -= 23;
      }
      y -= 14;
    }

    // Editorial note box
    if (y > 180) {
      page.drawLine({
        start: { x: 64, y: y - 10 },
        end: { x: 64, y: y - 62 },
        thickness: 2.5,
        color: rgb(0.12, 0.37, 0.26)
      });
      const note = 'Documento PDF real servido desde almacenamiento privado en Folio. Renderizado en canvas sin enlace de descarga directa.';
      let ny = y - 24;
      for (const nl of wrapLines(note, fontSans, 10.5, width - 160)) {
        page.drawText(nl, { x: 78, y: ny, size: 10.5, font: fontSans, color: rgb(0.38, 0.36, 0.33) });
        ny -= 16;
      }
    }

    // Footer
    page.drawLine({
      start: { x: 64, y: 66 },
      end: { x: width - 64, y: 66 },
      thickness: 0.7,
      color: rgb(0.84, 0.82, 0.78)
    });
    page.drawText('Edicion protegida - Solo lectura', {
      x: 64, y: 46, size: 9, font: fontSans, color: rgb(0.45, 0.43, 0.40)
    });
    const pgLabel = `${idx + 1} / ${pages.length}`;
    page.drawText(pgLabel, {
      x: width - 64 - fontSans.widthOfTextAtSize(pgLabel, 9),
      y: 46, size: 9, font: fontSans, color: rgb(0.45, 0.43, 0.40)
    });
  });

  const bytes = await doc.save();
  fs.writeFileSync(outputPath, bytes);
  return bytes.length;
}

async function getPdfPageCount(pdfPath) {
  const bytes = fs.readFileSync(pdfPath);
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  return doc.getPageCount();
}

function safeResolveIn(baseDir, filename) {
  const base = path.basename(String(filename || ''));
  const resolved = path.resolve(baseDir, base);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Ruta de archivo no permitida');
  }
  return resolved;
}

/**
 * Generates (and caches) a preview PDF containing ONLY pages 1..previewPages,
 * guaranteeing that locked pages are never sent to unauthorized browsers.
 */
async function getPreviewPdfPath(book) {
  const srcPath = safeResolveIn(config.pdfDir, book.pdf_filename);
  const count = Math.max(1, Math.min(Number(book.preview_pages) || 1, Number(book.total_pages) || 1));
  const cacheName = `${book.id}-p${count}.pdf`;
  const previewPath = path.join(config.previewDir, cacheName);

  if (fs.existsSync(previewPath)) {
    const srcStat = fs.statSync(srcPath);
    const prevStat = fs.statSync(previewPath);
    if (prevStat.mtimeMs >= srcStat.mtimeMs) {
      return previewPath;
    }
  }

  const srcBytes = fs.readFileSync(srcPath);
  const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
  const maxPages = Math.min(count, srcDoc.getPageCount());
  const previewDoc = await PDFDocument.create();
  const indices = Array.from({ length: maxPages }, (_, i) => i);
  const copied = await previewDoc.copyPages(srcDoc, indices);
  for (const page of copied) previewDoc.addPage(page);

  const outBytes = await previewDoc.save();
  fs.writeFileSync(previewPath, outBytes);
  return previewPath;
}

function invalidatePreviewCache(bookId) {
  if (!fs.existsSync(config.previewDir)) return;
  for (const file of fs.readdirSync(config.previewDir)) {
    if (file.startsWith(`${bookId}-p`) && file.endsWith('.pdf')) {
      try { fs.unlinkSync(path.join(config.previewDir, file)); } catch {}
    }
  }
}

module.exports = {
  createSamplePdf,
  getPdfPageCount,
  safeResolveIn,
  getPreviewPdfPath,
  invalidatePreviewCache
};
