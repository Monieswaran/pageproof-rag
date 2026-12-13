import { createHash } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../app.js';
import { pool } from '../db.js';
import { saveVersionPages } from '../modules/documents/documents.repository.js';
import { MAX_UPLOAD_BYTES } from '../modules/documents/documents.service.js';
import { waitForIndexing } from '../modules/indexing/indexing.service.js';
import { makePdf } from './pdf-fixture.js';
import { grid, makePositionedPdf } from './table-pdf-fixture.js';

// Never call Gemini from tests: a deterministic fake stands in for embedTexts
vi.mock('../modules/indexing/embeddings.js', async (importOriginal) => {
  const { fakeEmbed } = await import('./fake-embeddings.js');
  return {
    ...(await importOriginal<
      typeof import('../modules/indexing/embeddings.js')
    >()),
    embedTexts: vi.fn(fakeEmbed),
  };
});

// Background indexing jobs must finish before the tables are wiped or the pool closes
afterAll(async () => {
  await waitForIndexing();
  await pool.end();
});
beforeEach(async () => {
  await waitForIndexing();
  await pool.query('TRUNCATE users CASCADE');
});

const PDF = makePdf([['Hello from page one']]);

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

const upload = (
  cookie: string | undefined,
  body: Buffer,
  filename = 'report.pdf',
  type = 'application/pdf',
) => {
  const req = request(app)
    .post('/documents')
    .set('Content-Type', type)
    .set('X-Filename', encodeURIComponent(filename));
  return (cookie ? req.set('Cookie', cookie) : req).send(body);
};

const list = (cookie?: string) => {
  const req = request(app).get('/documents');
  return cookie ? req.set('Cookie', cookie) : req;
};

const documentCount = async () =>
  (await pool.query('SELECT 1 FROM documents')).rowCount;

describe('upload', () => {
  it('stores the PDF bytes in Postgres for the uploading user', async () => {
    const cookie = await signupCookie('ada@example.com');
    const res = await upload(cookie, PDF, 'Quarterly Résumé.pdf');

    expect(res.status).toBe(201);
    expect(res.body.document).toEqual({
      id: expect.any(String),
      title: 'Quarterly Résumé',
      filename: 'Quarterly Résumé.pdf',
      sizeBytes: PDF.length,
      status: 'processing', // parsed; indexing runs in the background
      error: null,
      pageCount: 1,
      createdAt: expect.any(String),
    });

    const { rows } = await pool.query(
      `SELECT v.file_data, v.sha256, v.version_number, v.is_active, v.user_id, u.email
       FROM document_versions v JOIN users u ON u.id = v.user_id
       WHERE v.document_id = $1`,
      [res.body.document.id],
    );
    expect(rows).toHaveLength(1);
    expect(Buffer.isBuffer(rows[0].file_data)).toBe(true);
    expect(rows[0].file_data.equals(PDF)).toBe(true);
    expect(rows[0].sha256).toBe(createHash('sha256').update(PDF).digest('hex'));
    expect(rows[0].version_number).toBe(1);
    expect(rows[0].email).toBe('ada@example.com');

    await waitForIndexing();
    const { rows: after } = await pool.query(
      'SELECT status, is_active FROM document_versions WHERE document_id = $1',
      [res.body.document.id],
    );
    expect(after[0]).toEqual({ status: 'ready', is_active: true });
  });

  it.each([
    ['a non-.pdf filename', PDF, 'notes.txt', 'application/pdf', 400],
    ['a missing filename', PDF, '', 'application/pdf', 400],
    [
      'a 256-character filename',
      PDF,
      `${'a'.repeat(252)}.pdf`,
      'application/pdf',
      400,
    ],
    ['a non-PDF Content-Type', PDF, 'report.pdf', 'text/plain', 415],
    [
      'bytes without a PDF signature',
      Buffer.from('hello, not a pdf'),
      'report.pdf',
      'application/pdf',
      400,
    ],
    [
      'a PNG renamed to .pdf',
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]),
      'image.pdf',
      'application/pdf',
      400,
    ],
  ])('rejects %s', async (_label, body, filename, type, status) => {
    const cookie = await signupCookie('ada@example.com');
    const res = await upload(cookie, body, filename, type);
    expect(res.status).toBe(status);
    expect(res.body.error.message).toEqual(expect.any(String));
    expect(await documentCount()).toBe(0);
  });

  it('rejects a malformed filename encoding with 400', async () => {
    const cookie = await signupCookie('ada@example.com');
    const res = await request(app)
      .post('/documents')
      .set('Cookie', cookie)
      .set('Content-Type', 'application/pdf')
      .set('X-Filename', '%E0%A4%A.pdf')
      .send(PDF);
    expect(res.status).toBe(400);
    expect(await documentCount()).toBe(0);
  });

  it('accepts exactly 20 MB and rejects one byte more with 413', async () => {
    const cookie = await signupCookie('ada@example.com');
    const exact = Buffer.alloc(MAX_UPLOAD_BYTES, 0x20);
    PDF.copy(exact);
    expect((await upload(cookie, exact)).status).toBe(201);

    const over = Buffer.alloc(MAX_UPLOAD_BYTES + 1, 0x20);
    PDF.copy(over);
    const res = await upload(cookie, over);
    expect(res.status).toBe(413);
    expect(res.body.error.message).toMatch(/20 MB/);
    expect(await documentCount()).toBe(1);
  });

  it('rejects an unauthenticated upload with 401', async () => {
    const res = await upload(undefined, PDF);
    expect(res.status).toBe(401);
    expect(await documentCount()).toBe(0);
  });
});

describe('library', () => {
  it('lists the user’s documents newest first, without file contents', async () => {
    const cookie = await signupCookie('ada@example.com');
    expect((await list(cookie)).body).toEqual({ documents: [] });

    await upload(cookie, PDF, 'first.pdf');
    await upload(cookie, PDF, 'second.pdf');

    const res = await list(cookie);
    expect(res.status).toBe(200);
    expect(
      res.body.documents.map((d: { filename: string }) => d.filename),
    ).toEqual(['second.pdf', 'first.pdf']);
    for (const doc of res.body.documents)
      expect(Object.keys(doc).sort()).toEqual([
        'createdAt',
        'error',
        'filename',
        'id',
        'pageCount',
        'sizeBytes',
        'status',
        'title',
      ]);
  });

  it('rejects an unauthenticated listing with 401', async () => {
    const res = await list();
    expect(res.status).toBe(401);
  });

  it('never shows one user’s documents to another', async () => {
    const ada = await signupCookie('ada@example.com');
    const bob = await signupCookie('bob@example.com');
    await upload(ada, PDF, 'ada-private.pdf');
    await upload(bob, PDF, 'bob-private.pdf');

    const adaDocs = (await list(ada)).body.documents;
    const bobDocs = (await list(bob)).body.documents;
    expect(adaDocs.map((d: { filename: string }) => d.filename)).toEqual([
      'ada-private.pdf',
    ]);
    expect(bobDocs.map((d: { filename: string }) => d.filename)).toEqual([
      'bob-private.pdf',
    ]);
  });
});

const pagesOf = async (documentId: string) =>
  (
    await pool.query<{ page_number: number; content: string; user_id: string }>(
      `SELECT page_number, content, user_id FROM document_pages
       WHERE document_id = $1 ORDER BY page_number`,
      [documentId],
    )
  ).rows;

const versionOf = async (documentId: string) =>
  (
    await pool.query(
      `SELECT status, error, page_count, sha256, file_data FROM document_versions
       WHERE document_id = $1`,
      [documentId],
    )
  ).rows[0];

describe('page-aware parsing', () => {
  it('stores each page’s text separately, numbered from 1, then indexes the version', async () => {
    const cookie = await signupCookie('ada@example.com');
    const pdf = makePdf([
      ['Alpha introduction', 'continues here'],
      null, // a page with no text keeps its number
      ['Gamma conclusion'],
    ]);
    const res = await upload(cookie, pdf, 'three-pages.pdf');
    expect(res.status).toBe(201);
    expect(res.body.document).toMatchObject({
      status: 'processing',
      error: null,
      pageCount: 3,
    });

    const pages = await pagesOf(res.body.document.id);
    expect(pages.map((p) => [p.page_number, p.content])).toEqual([
      [1, 'Alpha introduction\ncontinues here'],
      [2, ''],
      [3, 'Gamma conclusion'],
    ]);
    // No text bleeds across a page boundary
    expect(pages[0]?.content).not.toContain('Gamma');
    expect(pages[2]?.content).not.toContain('Alpha');

    await waitForIndexing();
    const version = await versionOf(res.body.document.id);
    expect(version.status).toBe('ready');
    expect(version.page_count).toBe(3);
    expect(version.file_data.equals(pdf)).toBe(true);
  });

  it.each([
    [
      'a malformed PDF',
      Buffer.from(`%PDF-1.7\n${'not really a pdf '.repeat(20)}`),
      /could not be read/,
    ],
    [
      'a truncated PDF',
      makePdf([['Alpha'], ['Beta']]).subarray(0, 300),
      /could not be read/,
    ],
    [
      'a PDF with no extractable text',
      makePdf([null, null]),
      /no extractable text/,
    ],
  ])(
    'marks %s failed, keeps the original file and stores no pages',
    async (_label, pdf, reason) => {
      const cookie = await signupCookie('ada@example.com');
      const res = await upload(cookie, pdf, 'broken.pdf');
      expect(res.status).toBe(201);
      expect(res.body.document).toMatchObject({
        status: 'failed',
        pageCount: null,
      });
      expect(res.body.document.error).toMatch(reason);

      const version = await versionOf(res.body.document.id);
      expect(version.status).toBe('failed');
      expect(version.error).toMatch(reason);
      expect(version.page_count).toBeNull();
      expect(version.file_data.equals(pdf)).toBe(true);
      expect(version.sha256).toBe(
        createHash('sha256').update(pdf).digest('hex'),
      );
      expect(await pagesOf(res.body.document.id)).toEqual([]);

      const [listed] = (await list(cookie)).body.documents;
      expect(listed).toMatchObject({ status: 'failed', error: version.error });
    },
  );

  it('keeps pages with their owner and cannot attach pages to another user’s version', async () => {
    const ada = await signupCookie('ada@example.com');
    const bob = await signupCookie('bob@example.com');
    const adaDoc = (await upload(ada, makePdf([['Ada secret']]))).body.document;
    const bobDoc = (await upload(bob, makePdf([['Bob notes']]))).body.document;

    const adaPages = await pagesOf(adaDoc.id);
    const bobPages = await pagesOf(bobDoc.id);
    expect(adaPages.map((p) => p.content)).toEqual(['Ada secret']);
    expect(bobPages.map((p) => p.content)).toEqual(['Bob notes']);
    expect(adaPages[0]?.user_id).not.toBe(bobPages[0]?.user_id);

    // The composite FK refuses a page whose owner differs from its version's
    await expect(
      pool.query(
        `INSERT INTO document_pages (version_id, document_id, user_id, page_number, content)
         SELECT v.id, v.document_id, $2, 2, 'injected'
         FROM document_versions v WHERE v.document_id = $1`,
        [adaDoc.id, bobPages[0]?.user_id],
      ),
    ).rejects.toThrow(/foreign key/);

    expect(
      (await list(bob)).body.documents.map((d: { id: string }) => d.id),
    ).toEqual([bobDoc.id]);
  });

  it('deleting a document removes its pages', async () => {
    const cookie = await signupCookie('ada@example.com');
    const { id } = (await upload(cookie, makePdf([['One'], ['Two']]))).body
      .document;
    expect(await pagesOf(id)).toHaveLength(2);
    await pool.query('DELETE FROM documents WHERE id = $1', [id]);
    expect(await pagesOf(id)).toEqual([]);
  });
});

describe('deletion', () => {
  const TABLE_PDF = makePositionedPdf([
    grid(
      [
        ['Region', 'Q1', 'Q2'],
        ['North', '1,200', '1,450'],
        ['South', '980', '1,010'],
      ],
      { columns: [72, 220, 340] },
    ),
  ]);
  const del = (id: string, cookie?: string) => {
    const req = request(app).delete(`/documents/${id}`);
    return cookie ? req.set('Cookie', cookie) : req;
  };
  /** Rows belonging to a document, table by table. */
  const rowsOf = async (id: string) => {
    const { rows } = await pool.query(
      `SELECT
         (SELECT count(*)::int FROM documents WHERE id = $1) AS documents,
         (SELECT count(*)::int FROM document_versions WHERE document_id = $1) AS versions,
         (SELECT count(*)::int FROM document_pages WHERE document_id = $1) AS pages,
         (SELECT count(*)::int FROM document_tables WHERE document_id = $1) AS tables,
         (SELECT count(*)::int FROM chunks WHERE document_id = $1) AS chunks`,
      [id],
    );
    return rows[0] as Record<string, number>;
  };
  const gone = {
    documents: 0,
    versions: 0,
    pages: 0,
    tables: 0,
    chunks: 0,
  };
  async function indexed(cookie: string): Promise<string> {
    const res = await upload(cookie, TABLE_PDF);
    await waitForIndexing();
    return res.body.document.id as string;
  }

  it('removes the document and everything under it, and nothing else', async () => {
    const ada = await signupCookie('ada@example.com');
    const doc = await indexed(ada);
    const kept = await indexed(ada);
    const others = await indexed(await signupCookie('bob@example.com'));
    const before = await rowsOf(doc);
    for (const n of Object.values(before)) expect(n).toBeGreaterThan(0);

    const res = await del(doc, ada);

    expect(res.status).toBe(204);
    expect(await rowsOf(doc)).toEqual(gone);
    expect(await rowsOf(kept)).toEqual(before);
    expect(await rowsOf(others)).toEqual(before);
    const ids = (await list(ada)).body.documents.map(
      (d: { id: string }) => d.id,
    );
    expect(ids).toEqual([kept]);
  });

  it('requires a session', async () => {
    const doc = await indexed(await signupCookie('ada@example.com'));
    expect((await del(doc)).status).toBe(401);
    expect((await rowsOf(doc)).documents).toBe(1);
  });

  it('answers the same 404 for another user’s, a missing and a malformed id', async () => {
    const doc = await indexed(await signupCookie('ada@example.com'));
    const bob = await signupCookie('bob@example.com');
    const before = await rowsOf(doc);

    const responses = [
      await del(doc, bob),
      await del('00000000-0000-4000-8000-000000000000', bob),
      await del('not-a-uuid', bob),
    ];

    for (const res of responses) {
      expect(res.status).toBe(404);
      expect(res.body).toEqual(responses[0]?.body);
    }
    expect(await rowsOf(doc)).toEqual(before);
  });

  it('leaves nothing behind when deleted while it is being indexed', async () => {
    const ada = await signupCookie('ada@example.com');
    const res = await upload(ada, TABLE_PDF);
    const id = res.body.document.id as string;

    expect((await del(id, ada)).status).toBe(204);
    await waitForIndexing();

    expect(await rowsOf(id)).toEqual(gone);
  });

  // An upload stores its pages while the document is already listed, so a delete
  // can arrive in between. Both lock the document first, or they deadlock.
  it('does not deadlock with pages being saved', async () => {
    await signupCookie('ada@example.com');
    const { rows } = await pool.query(
      `WITH d AS (
         INSERT INTO documents (user_id, title) SELECT id, 't' FROM users
         RETURNING id, user_id
       )
       INSERT INTO document_versions
         (document_id, user_id, version_number, filename, mime_type, size_bytes, sha256, file_data)
       SELECT id, user_id, 1, 'a.pdf', 'application/pdf', 1, repeat('0', 64), '\\x00' FROM d
       RETURNING id, document_id, user_id`,
    );
    const v = rows[0];
    const deleter = await pool.connect();
    try {
      await deleter.query('BEGIN');
      await deleter.query('SELECT 1 FROM documents WHERE id = $1 FOR UPDATE', [
        v.document_id,
      ]);
      const saving = saveVersionPages(v.user_id, v.id, ['text'], {
        tables: [],
        warnings: [],
      }).catch((err: Error) => err);
      await vi.waitFor(async () => {
        const blocked = await pool.query(
          `SELECT 1 FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        expect(blocked.rowCount).toBeGreaterThan(0);
      });

      await deleter.query('DELETE FROM documents WHERE id = $1', [
        v.document_id,
      ]);
      await deleter.query('COMMIT');

      // The delete wins cleanly; the save then finds no version
      expect(String(await saving)).toContain('not found');
    } finally {
      await deleter.query('ROLLBACK');
      deleter.release();
    }
  });
});
