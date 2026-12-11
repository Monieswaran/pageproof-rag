import { createHash } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../app.js';
import { pool } from '../db.js';
import { MAX_UPLOAD_BYTES } from '../modules/documents/documents.service.js';

afterAll(() => pool.end());
beforeEach(() => pool.query('TRUNCATE users CASCADE'));

const PDF = Buffer.from(
  '%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n',
);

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
      status: 'processing',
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
    expect(rows[0].is_active).toBe(false); // nothing is searchable until processing exists
    expect(rows[0].email).toBe('ada@example.com');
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
        'filename',
        'id',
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
