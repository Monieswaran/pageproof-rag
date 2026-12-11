import { createRequire } from 'node:module';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const pdfjsDir = createRequire(import.meta.url)
  .resolve('pdfjs-dist/package.json')
  .replace(/package\.json$/, '');

/** A parse failure whose message is safe to store and show to the user. */
export class PdfTextError extends Error {}

/**
 * Extracts each page's text, in page order: element i is page i + 1 (the
 * physical page index, not a printed page label). Empty pages are kept as ''
 * so page numbers and boundaries stay intact.
 */
// shortcut: pdf.js runs on the API's main thread, so a large PDF blocks other
// requests while it parses; move this into worker_threads if that starts to matter.
export async function extractPdfPages(data: Buffer): Promise<string[]> {
  const task = getDocument({
    data: new Uint8Array(data), // a copy: pdf.js may take ownership of what it is given
    disableFontFace: true,
    useSystemFonts: false,
    standardFontDataUrl: `${pdfjsDir}standard_fonts/`,
    verbosity: 0,
  });
  try {
    let pdf;
    try {
      pdf = await task.promise;
    } catch (err) {
      if (err instanceof Error && err.name === 'PasswordException')
        throw new PdfTextError('The PDF is password-protected');
      throw new PdfTextError('The PDF could not be read; it may be damaged');
    }

    const pages: string[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      let text = '';
      try {
        const page = await pdf.getPage(n);
        const content = await page.getTextContent();
        for (const item of content.items)
          if ('str' in item) text += item.str + (item.hasEOL ? '\n' : '');
        page.cleanup();
      } catch {
        throw new PdfTextError(`Page ${n} of the PDF could not be read`);
      }
      pages.push(normalize(text));
    }

    if (!pages.some((p) => p.length > 0))
      throw new PdfTextError(
        'The PDF has no extractable text (scanned PDFs are not supported yet)',
      );
    return pages;
  } finally {
    await task.destroy();
  }
}

function normalize(text: string): string {
  return (
    text
      // Postgres text cannot hold NUL; other control chars are noise
      // eslint-disable-next-line no-control-regex -- matching control characters is the point
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}
