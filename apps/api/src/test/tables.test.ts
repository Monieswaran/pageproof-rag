import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../app.js';
import { pool } from '../db.js';
import {
  listVersionTables,
  saveVersionTables,
} from '../modules/documents/documents.repository.js';
import {
  detectTables,
  extractPdfTables,
  summarizeTable,
} from '../modules/documents/pdf-tables.js';
import {
  grid,
  makePositionedPdf,
  type PlacedText,
} from './table-pdf-fixture.js';

afterAll(() => pool.end());
beforeEach(() => pool.query('TRUNCATE users CASCADE'));

const columns = [72, 220, 320];
const SALES = grid(
  [
    ['Region', 'Q1 Sales', 'Q2 Sales'],
    ['North', '1,200', '1,450'],
    ['South West', '980', '1,010'],
    ['East', '2,300', '2,050'],
  ],
  { columns },
);
const prose = (top = 740): PlacedText[] => [
  {
    text: 'This report reviews quarterly sales for each region.',
    x: 72,
    y: top,
  },
  { text: 'Figures are in thousands of dollars.', x: 72, y: top - 16 },
];

describe('table detection', () => {
  it('extracts a table with its page number, headers and rows', async () => {
    const pdf = makePositionedPdf([
      prose(),
      [...prose(), ...SALES, { text: 'Totals are unaudited.', x: 72, y: 600 }],
    ]);
    const { tables, warnings } = await extractPdfTables(pdf);

    expect(warnings).toEqual([]);
    expect(tables).toHaveLength(1);
    expect(tables[0]).toMatchObject({
      pageNumber: 2,
      tableIndex: 0,
      headers: ['Region', 'Q1 Sales', 'Q2 Sales'],
      rows: [
        ['North', '1,200', '1,450'],
        ['South West', '980', '1,010'],
        ['East', '2,300', '2,050'],
      ],
    });
  });

  it('keeps each value under its own header when a cell is empty', async () => {
    const pdf = makePositionedPdf([
      grid(
        [
          ['Item', 'Owner', 'Due'],
          ['Audit', '', 'March'],
          ['Budget', 'Finance', ''],
        ],
        { columns },
      ),
    ]);
    const [table] = (await extractPdfTables(pdf)).tables;
    expect(table?.rows).toEqual([
      ['Audit', '', 'March'],
      ['Budget', 'Finance', ''],
    ]);
    // Row/header relationship: each value is read back by its header
    const record = Object.fromEntries(
      table?.headers.map((h, i) => [h, table.rows[0]?.[i]]) ?? [],
    );
    expect(record).toEqual({ Item: 'Audit', Owner: '', Due: 'March' });
  });

  it('reads rows drawn as one kerned text array, as word processors emit them', async () => {
    const row = (y: number, cells: string[]) =>
      `BT /F1 10 Tf 72 ${y} Td [${cells.map((c) => `(${c})`).join(' -9000 ')}] TJ ET`;
    const pdf = makePositionedPdf([
      [
        row(700, ['Plan', 'Seats', 'Price']),
        row(684, ['Basic', '5', '$10']),
        row(668, ['Team', '25', '$40']),
      ].join('\n'),
    ]);
    const [table] = (await extractPdfTables(pdf)).tables;
    expect(table?.headers).toEqual(['Plan', 'Seats', 'Price']);
    expect(table?.rows).toEqual([
      ['Basic', '5', '$10'],
      ['Team', '25', '$40'],
    ]);
  });

  it('attributes tables on different pages to the right page', async () => {
    const pdf = makePositionedPdf([SALES, prose(), SALES]);
    const { tables } = await extractPdfTables(pdf);
    expect(tables.map((t) => [t.pageNumber, t.tableIndex])).toEqual([
      [1, 0],
      [3, 0],
    ]);
  });

  it('finds no tables in a prose-only PDF', async () => {
    const pdf = makePositionedPdf([prose(), prose(500)]);
    expect(await extractPdfTables(pdf)).toEqual({ tables: [], warnings: [] });
  });

  it('does not treat two columns of prose as a table', () => {
    const line = 'a long sentence of ordinary prose that fills a column';
    const items = [0, 1, 2, 3].flatMap((i) => [
      run(line, 72, 700 - i * 14),
      run(line, 400, 700 - i * 14),
    ]);
    expect(detectTables(1, items)).toEqual({ tables: [], warnings: [] });
  });

  it('reports, and does not invent, a table whose cells do not line up', async () => {
    const pdf = makePositionedPdf([
      [
        ...grid([['Region', 'Q1 Sales', 'Q2 Sales']], { columns }),
        // spans the first two columns, so no single grid fits every line
        { text: 'All regions combined, both quarters', x: 72, y: 684 },
        { text: '9,990', x: 320, y: 684 },
        ...grid([['North', '1,200', '1,450']], { columns, top: 668 }),
      ],
    ]);
    const { tables, warnings } = await extractPdfTables(pdf);
    expect(tables).toEqual([]);
    expect(warnings).toEqual([
      expect.stringMatching(/^Page 1: a table-like region .* plain text/),
    ]);
  });

  it('rejects a PDF it cannot open', async () => {
    await expect(
      extractPdfTables(Buffer.from('%PDF-1.7\nnot really a pdf\n%%EOF\n')),
    ).rejects.toThrow();
  });
});

describe('table summary', () => {
  it('names the page, columns, row labels and numeric ranges', () => {
    const summary = summarizeTable({
      pageNumber: 2,
      tableIndex: 0,
      headers: ['Region', 'Q1 Sales', 'Notes'],
      rows: [
        ['North', '1,200', 'steady'],
        ['South', '980', ''],
        ['East', '$2,300', 'new office'],
      ],
    });
    expect(summary).toBe(
      'Table on page 2 with 3 rows and 3 columns: Region, Q1 Sales, Notes. ' +
        'Region values: North, South, East. Q1 Sales ranges from 980 to $2,300.',
    );
  });

  it('names unlabeled columns and shortens long label lists', () => {
    const rows = Array.from({ length: 7 }, (_, i) => [`R${i + 1}`, `${i}`]);
    const summary = summarizeTable({
      pageNumber: 1,
      tableIndex: 0,
      headers: ['', 'Score'],
      rows,
    });
    expect(summary).toContain('2 columns: column 1, Score.');
    expect(summary).toContain(
      'column 1 values: R1, R2, R3, R4, R5, and 2 more.',
    );
    expect(summary).toContain('Score ranges from 0 to 6.');
  });
});

describe('table storage', () => {
  it('stores the tables of an uploaded PDF without changing its status or bytes', async () => {
    const ada = await signupCookie('ada@example.com');
    const pdf = makePositionedPdf([prose(), SALES]);
    const res = await upload(ada, pdf);

    expect(res.status).toBe(201);
    // Only page parsing (Issue #4) may set 'ready'; tables never do
    expect(res.body.document.status).toBe('processing');
    expect(res.body.document).not.toHaveProperty('versionId');

    const { rows } = await pool.query(
      `SELECT t.page_number, t.headers, t.data_rows, t.summary, t.user_id = v.user_id AS same_user,
         v.file_data, v.table_warnings
       FROM document_tables t JOIN document_versions v ON v.id = t.version_id
       WHERE v.document_id = $1`,
      [res.body.document.id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      page_number: 2,
      headers: ['Region', 'Q1 Sales', 'Q2 Sales'],
      data_rows: [
        ['North', '1,200', '1,450'],
        ['South West', '980', '1,010'],
        ['East', '2,300', '2,050'],
      ],
      same_user: true,
      table_warnings: [],
    });
    expect(rows[0].summary).toMatch(/^Table on page 2 with 3 rows/);
    expect(rows[0].file_data.equals(pdf)).toBe(true);
  });

  it('keeps an unreadable PDF as uploaded, with no tables and no false success', async () => {
    const ada = await signupCookie('ada@example.com');
    const pdf = Buffer.from('%PDF-1.7\ngarbage\n%%EOF\n');
    const res = await upload(ada, pdf);

    expect(res.status).toBe(201);
    expect(res.body.document.status).toBe('processing');
    const { rows } = await pool.query(
      'SELECT status, file_data, table_warnings FROM document_versions',
    );
    expect(rows).toMatchObject([{ status: 'processing', table_warnings: [] }]);
    expect(rows[0].file_data.equals(pdf)).toBe(true);
    expect(await tableCount()).toBe(0);
  });

  it('stores a partly unreadable result atomically, or not at all', async () => {
    const { userId, versionId } = await uploadedVersion('ada@example.com');
    const [good] = (await extractPdfTables(makePositionedPdf([SALES]))).tables;
    if (!good) throw new Error('fixture has no table');

    await expect(
      saveVersionTables(userId, versionId, {
        tables: [good, { ...good, pageNumber: 0 }], // violates page_number >= 1
        warnings: ['Page 3 could not be scanned for tables'],
      }),
    ).rejects.toThrow();
    expect(await tableCount()).toBe(0);
    const { rows } = await pool.query(
      'SELECT table_warnings FROM document_versions WHERE id = $1',
      [versionId],
    );
    expect(rows[0].table_warnings).toEqual([]);
  });

  it('keeps one user’s tables from another', async () => {
    const ada = await uploadedVersion('ada@example.com', [SALES]);
    const bob = await uploadedVersion('bob@example.com');

    expect(await listVersionTables(ada.userId, ada.versionId)).toHaveLength(1);
    expect(await listVersionTables(bob.userId, ada.versionId)).toEqual([]);

    // Bob cannot write tables onto Ada's version
    await expect(
      saveVersionTables(bob.userId, ada.versionId, {
        tables: [],
        warnings: ['x'],
      }),
    ).rejects.toThrow(/not found for user/);

    // Nor can a row claim Ada's version under Bob's id: the composite FK refuses it
    await expect(
      pool.query(
        `INSERT INTO document_tables
           (version_id, document_id, user_id, page_number, table_index, headers, data_rows, summary)
         SELECT id, document_id, $2, 1, 5, '[]', '[]', 's' FROM document_versions WHERE id = $1`,
        [ada.versionId, bob.userId],
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it('deletes tables with their document', async () => {
    const ada = await uploadedVersion('ada@example.com', [SALES]);
    expect(await tableCount()).toBe(1);
    await pool.query('DELETE FROM documents WHERE id = $1', [ada.documentId]);
    expect(await tableCount()).toBe(0);
  });
});

function run(str: string, x: number, y: number) {
  return {
    str,
    transform: [10, 0, 0, 10, x, y],
    width: str.length * 5,
    height: 10,
  };
}

const tableCount = async () =>
  (await pool.query('SELECT 1 FROM document_tables')).rowCount;

async function signupCookie(email: string): Promise<string> {
  const res = await request(app)
    .post('/auth/signup')
    .send({ email, password: 'correct horse battery' });
  const session = ([] as string[])
    .concat(res.headers['set-cookie'] ?? [])
    .find((c) => c.startsWith('session='));
  if (!session) throw new Error('No session cookie set');
  return session.slice(0, session.indexOf(';'));
}

const upload = (cookie: string, body: Buffer) =>
  request(app)
    .post('/documents')
    .set('Cookie', cookie)
    .set('Content-Type', 'application/pdf')
    .set('X-Filename', 'report.pdf')
    .send(body);

/** Signs up, uploads a PDF built from `pages`, and returns the ids involved. */
async function uploadedVersion(
  email: string,
  pages: PlacedText[][] = [prose()],
) {
  const res = await upload(await signupCookie(email), makePositionedPdf(pages));
  const { rows } = await pool.query<{
    userId: string;
    versionId: string;
    documentId: string;
  }>(
    `SELECT user_id AS "userId", id AS "versionId", document_id AS "documentId"
     FROM document_versions WHERE document_id = $1`,
    [res.body.document.id],
  );
  if (!rows[0]) throw new Error('upload stored no version');
  return rows[0];
}
