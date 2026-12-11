/**
 * Builds a small, valid PDF with one page per entry. Each page is a list of
 * text lines (Helvetica); null makes a page with no content stream at all.
 */
export function makePdf(pages: (string[] | null)[]): Buffer {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body); // returns the 1-based object number

  const catalog = add('');
  const pageTree = add('');
  const font = add(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  );
  const escape = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);

  const kids = pages.map((lines) => {
    let contents = '';
    if (lines) {
      const ops = lines
        .map(
          (line, i) =>
            `BT /F1 12 Tf 72 ${720 - i * 16} Td (${escape(line)}) Tj ET`,
        )
        .join('\n');
      const stream = add(
        `<< /Length ${Buffer.byteLength(ops, 'latin1')} >>\nstream\n${ops}\nendstream`,
      );
      contents = ` /Contents ${stream} 0 R`;
    }
    return add(
      `<< /Type /Page /Parent ${pageTree} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >>${contents} >>`,
    );
  });

  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pageTree} 0 R >>`;
  objects[pageTree - 1] =
    `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

  let out = '%PDF-1.7\n';
  const offsets = objects.map((body, i) => {
    const offset = Buffer.byteLength(out, 'latin1');
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets
    .map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)
    .join('');
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
