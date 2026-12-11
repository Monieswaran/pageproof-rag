import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

/** The fields of a pdf.js TextItem this module reads (pdf.js also yields marked-content items, which have no `str`). */
export type TextRun = {
  str: string;
  transform: number[];
  width: number;
  height: number;
};

/** A table found on one page: header cells plus data rows, each row aligned to the header's columns. */
export type PageTable = {
  pageNumber: number;
  /** Order of the table on its page, from the top, 0-based. */
  tableIndex: number;
  headers: string[];
  rows: string[][];
  summary: string;
};

/** What a scan found: tables it could structure, and plain-language notes on regions it could not. */
export type TableScan = { tables: PageTable[]; warnings: string[] };

type Cell = { text: string; x: number; right: number };
type Line = { y: number; size: number; cells: Cell[] };

// Gaps and tolerances are fractions of the font size, so they hold at any scale.
const LINE_TOLERANCE = 0.5; // runs this close vertically share a line
const COLUMN_GAP = 0.6; // a wider horizontal gap starts a new cell (a space is ~0.28)
const MAX_LINE_SPACING = 3; // a wider vertical gap ends a table
const MIN_LINES = 3; // header + 2 rows: two 2-cell lines are too common outside tables
const MAX_MEDIAN_CELL_LENGTH = 50; // longer cells are multi-column prose, not a table

/**
 * Finds tables in one page's text runs from their geometry alone: consecutive
 * lines of 2+ cells whose cells fall into the same column grid. A block that
 * looks tabular but does not fit one grid (merged or spanning cells, uneven
 * columns) is reported in `warnings` rather than given an invented structure;
 * its text is still in the page text.
 */
export function detectTables(
  pageNumber: number,
  items: readonly (TextRun | object)[],
): TableScan {
  const tables: PageTable[] = [];
  const warnings: string[] = [];
  for (const block of tabularBlocks(toLines(items))) {
    const cells = block.flatMap((l) => l.cells);
    const lengths = cells.map((c) => c.text.length).sort((a, b) => a - b);
    if ((lengths[lengths.length >> 1] ?? 0) > MAX_MEDIAN_CELL_LENGTH) continue;

    const grid = toGrid(block);
    if (!grid) {
      warnings.push(
        `Page ${pageNumber}: a table-like region (${block.length} lines) has cells that do not line up in columns, so it is kept as plain text only`,
      );
      continue;
    }
    const [headers = [], ...rows] = grid;
    const table = { pageNumber, tableIndex: tables.length, headers, rows };
    tables.push({ ...table, summary: summarizeTable(table) });
  }
  return { tables, warnings };
}

function toLines(items: readonly (TextRun | object)[]): Line[] {
  const runs = items
    .filter((i): i is TextRun => 'str' in i && i.str.trim() !== '')
    // shortcut: rotated or skewed text is ignored; handle it if such tables show up
    .filter((r) => r.transform[1] === 0 && r.transform[2] === 0)
    .map((r) => ({
      text: r.str.trim(),
      x: r.transform[4] ?? 0,
      y: r.transform[5] ?? 0,
      right: (r.transform[4] ?? 0) + r.width,
      size: r.height || Math.abs(r.transform[3] ?? 0) || 1,
    }))
    .sort((a, b) => b.y - a.y || a.x - b.x);

  const lines: (Line & { runs: typeof runs })[] = [];
  for (const run of runs) {
    const line = lines.find(
      (l) => Math.abs(l.y - run.y) <= LINE_TOLERANCE * l.size,
    );
    if (line) line.runs.push(run);
    else lines.push({ y: run.y, size: run.size, cells: [], runs: [run] });
  }
  for (const line of lines) {
    line.runs.sort((a, b) => a.x - b.x);
    for (const run of line.runs) {
      const last = line.cells[line.cells.length - 1];
      if (last && run.x - last.right < COLUMN_GAP * line.size) {
        last.text += ' ' + run.text;
        last.right = Math.max(last.right, run.right);
      } else line.cells.push({ text: run.text, x: run.x, right: run.right });
    }
  }
  return lines.sort((a, b) => b.y - a.y);
}

/** Runs of MIN_LINES+ consecutive, closely spaced lines that each have 2+ cells. */
function tabularBlocks(lines: Line[]): Line[][] {
  const blocks: Line[][] = [];
  let current: Line[] = [];
  for (const line of lines) {
    const prev = current[current.length - 1];
    const fits =
      line.cells.length >= 2 &&
      (!prev || prev.y - line.y <= MAX_LINE_SPACING * prev.size);
    if (!fits && current.length) {
      blocks.push(current);
      current = [];
    }
    if (line.cells.length >= 2) current.push(line);
  }
  if (current.length) blocks.push(current);
  return blocks.filter((b) => b.length >= MIN_LINES);
}

/**
 * Columns are the x-ranges left after merging every overlapping cell range in
 * the block. Each line must put at most one cell in each column; a cell that
 * spans two columns merges them, which leaves two cells of some other line in
 * one column, so the block is rejected (null) instead of misaligned.
 */
function toGrid(block: Line[]): string[][] | null {
  const columns: { x: number; right: number }[] = [];
  for (const { x, right } of block
    .flatMap((l) => l.cells)
    .sort((a, b) => a.x - b.x)) {
    const last = columns[columns.length - 1];
    if (last && x <= last.right) last.right = Math.max(last.right, right);
    else columns.push({ x, right });
  }
  if (columns.length < 2) return null;

  const grid: string[][] = [];
  for (const line of block) {
    const row = columns.map(() => '');
    for (const cell of line.cells) {
      const col = columns.findIndex((c) => cell.x >= c.x && cell.x <= c.right);
      if (row[col] !== '') return null;
      row[col] = cell.text;
    }
    grid.push(row);
  }
  return grid;
}

const NUMBER = /^[-+(]?[$€£¥]?\s*\d[\d,]*(\.\d+)?\)?\s*%?$/;
const toNumber = (s: string) =>
  (s.startsWith('(') || s.startsWith('-') ? -1 : 1) *
  Number(s.replace(/[^\d.]/g, ''));

/**
 * A short, deterministic description of what the table holds: where it is,
 * its columns, its row labels and the range of each numeric column.
 */
// shortcut: template-based, not an LLM summary; swap in a model call once the
// chat task adds one, if templated summaries retrieve poorly.
export function summarizeTable(table: Omit<PageTable, 'summary'>): string {
  const { pageNumber, headers, rows } = table;
  const names = headers.map((h, i) => h || `column ${i + 1}`);
  const parts = [
    `Table on page ${pageNumber} with ${rows.length} row${rows.length === 1 ? '' : 's'} and ${names.length} columns: ${names.join(', ')}.`,
  ];

  const labels = rows.map((r) => r[0] ?? '').filter(Boolean);
  if (labels.length) {
    const shown = labels.slice(0, 5).join(', ');
    const more = labels.length > 5 ? `, and ${labels.length - 5} more` : '';
    parts.push(`${names[0]} values: ${shown}${more}.`);
  }

  for (let c = 1; c < names.length; c++) {
    const values = rows.map((r) => r[c] ?? '').filter(Boolean);
    if (!values.length || !values.every((v) => NUMBER.test(v))) continue;
    const sorted = [...values].sort((a, b) => toNumber(a) - toNumber(b));
    parts.push(
      `${names[c]} ranges from ${sorted[0]} to ${sorted[sorted.length - 1]}.`,
    );
  }
  return parts.join(' ');
}

/**
 * Scans every page of a PDF for tables. A page that cannot be read adds a
 * warning instead of failing the scan: tables enrich the page text, they are
 * not required for the document to be usable.
 */
// shortcut: parses the PDF a second time, apart from extractPdfPages (Issue #4);
// once that is merged, call detectTables(n, content.items) from its page loop instead.
export async function extractPdfTables(data: Buffer): Promise<TableScan> {
  const task = getDocument({
    data: new Uint8Array(data), // a copy: pdf.js may take ownership of what it is given
    disableFontFace: true,
    verbosity: 0,
  });
  try {
    const pdf = await task.promise;
    const scan: TableScan = { tables: [], warnings: [] };
    for (let n = 1; n <= pdf.numPages; n++) {
      try {
        const page = await pdf.getPage(n);
        const found = detectTables(n, (await page.getTextContent()).items);
        page.cleanup();
        scan.tables.push(...found.tables);
        scan.warnings.push(...found.warnings);
      } catch {
        scan.warnings.push(`Page ${n} could not be scanned for tables`);
      }
    }
    return scan;
  } finally {
    await task.destroy();
  }
}
