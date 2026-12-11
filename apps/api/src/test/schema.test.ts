import { createHash } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { migrate } from '../migrate.js';

const pool = new pg.Pool({ connectionString: inject('testDatabaseUrl') });
afterAll(() => pool.end());
// users is the root of every ownership chain, so this empties all user data
beforeEach(() => pool.query('TRUNCATE users CASCADE'));

const vec = (x: number) => `[${new Array(1536).fill(x).join(',')}]`;
const pdf = Buffer.from('%PDF-1.7 test');
const pdfSha = createHash('sha256').update(pdf).digest('hex');

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await pool.query(sql, params);
  if (!rows[0]) throw new Error(`No row returned: ${sql}`);
  return rows[0] as T;
}
const count = async (sql: string, params: unknown[] = []) =>
  Number(
    (await one<{ n: string }>(`SELECT count(*) AS n FROM ${sql}`, params)).n,
  );

const createUser = async (email: string) =>
  (
    await one<{ id: string }>(
      "INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id",
      [email],
    )
  ).id;
const createDocument = async (userId: string) =>
  (
    await one<{ id: string }>(
      "INSERT INTO documents (user_id, title) VALUES ($1, 'Doc') RETURNING id",
      [userId],
    )
  ).id;
const createVersion = async (
  documentId: string,
  userId: string,
  versionNumber: number,
  status = 'ready',
) =>
  (
    await one<{ id: string }>(
      `INSERT INTO document_versions
         (document_id, user_id, version_number, filename, mime_type, size_bytes, sha256, file_data, status)
       VALUES ($1, $2, $3, 'a.pdf', 'application/pdf', $4, $5, $6, $7) RETURNING id`,
      [documentId, userId, versionNumber, pdf.length, pdfSha, pdf, status],
    )
  ).id;
const createChunk = (
  userId: string,
  documentId: string,
  versionId: string,
  content = 'quarterly revenue grew',
  index = 0,
) =>
  pool.query(
    `INSERT INTO chunks (user_id, document_id, version_id, chunk_index, page_start, page_end, content, embedding)
     VALUES ($1, $2, $3, $4, 1, 1, $5, $6)`,
    [userId, documentId, versionId, index, content, vec(0.1)],
  );
const createChat = async (userId: string) =>
  (
    await one<{ id: string }>(
      'INSERT INTO chats (user_id) VALUES ($1) RETURNING id',
      [userId],
    )
  ).id;
const addMessage = (chatId: string, userId: string) =>
  pool.query(
    "INSERT INTO messages (chat_id, user_id, role, content) VALUES ($1, $2, 'user', 'hi')",
    [chatId, userId],
  );
const activeVersions = async (documentId: string) =>
  (
    await pool.query(
      'SELECT id FROM document_versions WHERE document_id = $1 AND is_active',
      [documentId],
    )
  ).rows.map((r: { id: string }) => r.id);

describe('migrations', () => {
  it('are idempotent and recorded', async () => {
    expect(await migrate(pool)).toEqual([]);
    const { rows } = await pool.query(
      'SELECT name FROM schema_migrations ORDER BY name',
    );
    expect(rows.map((r: { name: string }) => r.name)).toEqual([
      '001_extensions.sql',
      '002_core_schema.sql',
      '003_document_pages.sql',
      '004_document_tables.sql',
      '005_chunk_sources.sql',
    ]);
  });

  it('install pgvector', async () => {
    expect(await count("pg_extension WHERE extname = 'vector'")).toBe(1);
  });
});

describe('constraints', () => {
  it('requires unique, lowercase emails', async () => {
    await createUser('a@example.com');
    await expect(createUser('a@example.com')).rejects.toMatchObject({
      code: '23505',
    });
    await expect(createUser('B@example.com')).rejects.toMatchObject({
      code: '23514',
    });
  });

  it('validates version file metadata', async () => {
    const userId = await createUser('a@example.com');
    const documentId = await createDocument(userId);
    const insert = (size: number, sha: string, mime: string) =>
      pool.query(
        `INSERT INTO document_versions (document_id, user_id, version_number, filename, mime_type, size_bytes, sha256, file_data)
         VALUES ($1, $2, 1, 'a.pdf', $3, $4, $5, $6)`,
        [documentId, userId, mime, size, sha, pdf],
      );
    await expect(
      insert(pdf.length + 1, pdfSha, 'application/pdf'),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      insert(pdf.length, 'not-a-hash', 'application/pdf'),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      insert(pdf.length, pdfSha, 'text/plain'),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('rejects embeddings that are not 1536-dimensional and invalid page ranges', async () => {
    const userId = await createUser('a@example.com');
    const documentId = await createDocument(userId);
    const versionId = await createVersion(documentId, userId, 1);
    await expect(
      pool.query(
        `INSERT INTO chunks (user_id, document_id, version_id, chunk_index, page_start, page_end, content, embedding)
         VALUES ($1, $2, $3, 0, 1, 1, 'x', '[1,2,3]')`,
        [userId, documentId, versionId],
      ),
    ).rejects.toThrow(/dimensions/);
    await expect(
      pool.query(
        `INSERT INTO chunks (user_id, document_id, version_id, chunk_index, page_start, page_end, content, embedding)
         VALUES ($1, $2, $3, 0, 3, 2, 'x', $4)`,
        [userId, documentId, versionId, vec(0.1)],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('generates a full-text search vector for chunks', async () => {
    const userId = await createUser('a@example.com');
    const documentId = await createDocument(userId);
    const versionId = await createVersion(documentId, userId, 1);
    await createChunk(
      userId,
      documentId,
      versionId,
      'Quarterly revenues increased',
    );
    expect(
      await count("chunks WHERE tsv @@ plainto_tsquery('english', 'revenue')"),
    ).toBe(1);
  });
});

describe('cross-user ownership', () => {
  it("prevents attaching rows to another user's parent", async () => {
    const alice = await createUser('alice@example.com');
    const bob = await createUser('bob@example.com');
    const aliceDoc = await createDocument(alice);
    const aliceVersion = await createVersion(aliceDoc, alice, 1);
    const aliceChat = await createChat(alice);

    await expect(createVersion(aliceDoc, bob, 2)).rejects.toMatchObject({
      code: '23503',
    });
    await expect(
      createChunk(bob, aliceDoc, aliceVersion),
    ).rejects.toMatchObject({ code: '23503' });
    await expect(addMessage(aliceChat, bob)).rejects.toMatchObject({
      code: '23503',
    });
  });

  it('prevents a chunk pointing at a version of a different document', async () => {
    const alice = await createUser('alice@example.com');
    const docA = await createDocument(alice);
    const docB = await createDocument(alice);
    const versionA = await createVersion(docA, alice, 1);
    await expect(createChunk(alice, docB, versionA)).rejects.toMatchObject({
      code: '23503',
    });
  });

  it("does not let a user activate another user's version", async () => {
    const alice = await createUser('alice@example.com');
    const bob = await createUser('bob@example.com');
    const doc = await createDocument(alice);
    const version = await createVersion(doc, alice, 1);
    await expect(
      pool.query('SELECT activate_document_version($1, $2)', [version, bob]),
    ).rejects.toMatchObject({
      code: 'P0002',
    });
    expect(await activeVersions(doc)).toEqual([]);
  });
});

describe('active versions', () => {
  it('allows at most one active version per document', async () => {
    const userId = await createUser('a@example.com');
    const doc = await createDocument(userId);
    const v1 = await createVersion(doc, userId, 1);
    const v2 = await createVersion(doc, userId, 2);
    await pool.query(
      'UPDATE document_versions SET is_active = true WHERE id = $1',
      [v1],
    );
    await expect(
      pool.query(
        'UPDATE document_versions SET is_active = true WHERE id = $1',
        [v2],
      ),
    ).rejects.toMatchObject({
      code: '23505',
    });
  });

  it('only allows ready versions to be active', async () => {
    const userId = await createUser('a@example.com');
    const doc = await createDocument(userId);
    const v1 = await createVersion(doc, userId, 1, 'processing');
    await expect(
      pool.query(
        'UPDATE document_versions SET is_active = true WHERE id = $1',
        [v1],
      ),
    ).rejects.toMatchObject({
      code: '23514',
    });
  });

  it('switches the active version atomically', async () => {
    const userId = await createUser('a@example.com');
    const doc = await createDocument(userId);
    const v1 = await createVersion(doc, userId, 1);
    await pool.query('SELECT activate_document_version($1, $2)', [v1, userId]);
    const v2 = await createVersion(doc, userId, 2);
    await pool.query('SELECT activate_document_version($1, $2)', [v2, userId]);
    expect(await activeVersions(doc)).toEqual([v2]);
  });

  it('keeps the previous version active when the new one is not ready', async () => {
    const userId = await createUser('a@example.com');
    const doc = await createDocument(userId);
    const v1 = await createVersion(doc, userId, 1);
    await pool.query('SELECT activate_document_version($1, $2)', [v1, userId]);
    const v2 = await createVersion(doc, userId, 2, 'processing');
    await expect(
      pool.query('SELECT activate_document_version($1, $2)', [v2, userId]),
    ).rejects.toMatchObject({
      code: '23514',
    });
    expect(await activeVersions(doc)).toEqual([v1]);
  });

  it('searches only chunks of active versions through active_chunks', async () => {
    const userId = await createUser('a@example.com');
    const doc = await createDocument(userId);
    const v1 = await createVersion(doc, userId, 1);
    const v2 = await createVersion(doc, userId, 2);
    await createChunk(userId, doc, v1, 'old revenue figures');
    await createChunk(userId, doc, v2, 'new revenue figures');
    await pool.query('SELECT activate_document_version($1, $2)', [v2, userId]);

    const { rows } = await pool.query(
      `SELECT version_id FROM active_chunks
       WHERE user_id = $1 AND tsv @@ plainto_tsquery('english', 'revenue')
       ORDER BY embedding <=> $2 LIMIT 5`,
      [userId, vec(0.1)],
    );
    expect(rows).toEqual([{ version_id: v2 }]);
  });
});

describe('cascading deletion', () => {
  it('deleting a document removes its versions and chunks only', async () => {
    const userId = await createUser('a@example.com');
    const doc = await createDocument(userId);
    const other = await createDocument(userId);
    for (const n of [1, 2]) {
      const v = await createVersion(doc, userId, n);
      await createChunk(userId, doc, v);
    }
    const otherVersion = await createVersion(other, userId, 1);
    await createChunk(userId, other, otherVersion);
    const chat = await createChat(userId);
    await addMessage(chat, userId);

    await pool.query('DELETE FROM documents WHERE id = $1', [doc]);

    expect(await count('document_versions WHERE document_id = $1', [doc])).toBe(
      0,
    );
    expect(await count('chunks WHERE document_id = $1', [doc])).toBe(0);
    expect(await count('chunks WHERE document_id = $1', [other])).toBe(1);
    // Chat history is kept: citations are snapshots, not foreign keys
    expect(await count('messages WHERE chat_id = $1', [chat])).toBe(1);
  });

  it('deleting a user removes all of their data', async () => {
    const userId = await createUser('a@example.com');
    const keep = await createUser('b@example.com');
    const doc = await createDocument(userId);
    const v = await createVersion(doc, userId, 1);
    await createChunk(userId, doc, v);
    await addMessage(await createChat(userId), userId);
    await createDocument(keep);

    await pool.query('DELETE FROM users WHERE id = $1', [userId]);

    for (const table of [
      'documents',
      'document_versions',
      'document_pages',
      'chunks',
      'chats',
      'messages',
    ]) {
      expect(await count(`${table} WHERE user_id = $1`, [userId]), table).toBe(
        0,
      );
    }
    expect(await count('documents WHERE user_id = $1', [keep])).toBe(1);
  });
});
