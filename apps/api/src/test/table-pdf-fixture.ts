/** A piece of text drawn at (x, y) in PDF points; y grows upwards from the page bottom. */
export type PlacedText = { text: string; x: number; y: number };

/**
 * Builds a small, valid PDF with one page per entry, each a list of text runs
 * placed at exact coordinates (Helvetica 10pt), so table layouts can be drawn.
 * A string page is a raw content stream, for layouts runs cannot express.
 */
export function makePositionedPdf(pages: (PlacedText[] | string)[]): Buffer {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body); // returns the 1-based object number

  const catalog = add('');
  const pageTree = add('');
  const font = add(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  );
  const escape = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);

  const kids = pages.map((runs) => {
    const ops =
      typeof runs === 'string'
        ? runs
        : runs
            .map(
              ({ text, x, y }) =>
                `BT /F1 10 Tf ${x} ${y} Td (${escape(text)}) Tj ET`,
            )
            .join('\n');
    const stream = add(
      `<< /Length ${Buffer.byteLength(ops, 'latin1')} >>\nstream\n${ops}\nendstream`,
    );
    return add(
      `<< /Type /Page /Parent ${pageTree} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${stream} 0 R >>`,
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

/** Lays out a grid: one run per non-empty cell, columns at the given x positions, 16pt rows. */
export function grid(
  rows: string[][],
  { columns, top = 700 }: { columns: number[]; top?: number },
): PlacedText[] {
  return rows.flatMap((cells, r) =>
    cells.flatMap((text, c) => {
      const x = columns[c];
      return text && x !== undefined ? [{ text, x, y: top - r * 16 }] : [];
    }),
  );
}
