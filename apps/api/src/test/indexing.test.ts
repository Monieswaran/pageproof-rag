import request from 'supertest';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { app } from '../app.js';
import { pool } from '../db.js';
import {
  insertDocument,
  saveVersionPages,
} from '../modules/documents/documents.repository.js';
import type { PageTable } from '../modules/documents/pdf-tables.js';
import { EmbeddingError, embedTexts } from '../modules/indexing/embeddings.js';
import {
  enqueueIndexing,
  indexVersion,
  resumePendingIndexing,
  waitForIndexing,
} from '../modules/indexing/indexing.service.js';
import { fakeEmbed } from './fake-embeddings.js';
import { makePdf } from './pdf-fixture.js';

vi.mock('../modules/indexing/embeddings.js', async (importOriginal) => {
  const { fakeEmbed } = await import('./fake-embeddings.js');
  return {
    ...(await importOriginal<
      typeof import('../modules/indexing/embeddings.js')
    >()),
    embedTexts: vi.fn(fakeEmbed),
  };
});
const embed = vi.mocked(embedTexts);

let logged: string[] = [];
beforeEach(async () => {
  await waitForIndexing();
  await pool.query('TRUNCATE users CASCADE');
  embed.mockClear();
  embed.mockImplementation(fakeEmbed);
  logged = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(' '));
  });
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await waitForIndexing();
  await pool.end();
});

const SECRET_TEXT = 'Confidential merger plan for Project Falcon';

async function newUser(email: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id",
    [email],
  );
  return rows[0]?.id ?? '';
}

/** A version as upload leaves it after parsing: 'processing', pages and tables stored, nothing queued. */
async function parsedVersion(
  userId: string,
  pages: string[],
  tables: PageTable[] = [],
) {
  const { id: documentId, versionId } = await insertDocument(userId, {
    title: 'doc',
    filename: 'doc.pdf',
    sha256: '0'.repeat(64),
    data: Buffer.from('%PDF-'),
  });
  await saveVersionPages(userId, versionId, pages, { tables, warnings: [] });
  return { documentId, versionId };
}

/** Another version of an existing document; unparsed if no pages are given. */
async function nextVersion(
  userId: string,
  documentId: string,
  versionNumber: number,
  pages?: string[],
) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO document_versions
       (document_id, user_id, version_number, filename, mime_type, size_bytes, sha256, file_data)
     VALUES ($1, $2, $3, 'doc.pdf', 'application/pdf', 5, $4, '%PDF-'::bytea)
     RETURNING id`,
    [documentId, userId, versionNumber, '0'.repeat(64)],
  );
  const versionId = rows[0]?.id ?? '';
  if (pages)
    await saveVersionPages(userId, versionId, pages, {
      tables: [],
      warnings: [],
    });
  return versionId;
}

const table: PageTable = {
  pageNumber: 3,
  tableIndex: 0,
  headers: ['Region', 'Q1'],
  rows: [
    ['North', '1,200'],
    ['South', '980'],
  ],
  summary: 'Table on page 3 with 2 rows and 2 columns: Region, Q1.',
};

const chunksOf = async (versionId: string) =>
  (
    await pool.query(
      `SELECT chunk_index, page_start, page_end, source, table_index, content,
         user_id, document_id, vector_dims(embedding) AS dims
       FROM chunks WHERE version_id = $1 ORDER BY chunk_index`,
      [versionId],
    )
  ).rows;

const versionOf = async (versionId: string) =>
  (
    await pool.query(
      `SELECT status, error, is_active, page_count,
         (SELECT count(*)::int FROM document_pages WHERE version_id = v.id) AS pages,
         (SELECT count(*)::int FROM document_tables WHERE version_id = v.id) AS tables
       FROM document_versions v WHERE id = $1`,
      [versionId],
    )
  ).rows[0];

const activeChunkVersions = async (userId: string) =>
  (
    await pool.query<{ version_id: string }>(
      'SELECT DISTINCT version_id FROM active_chunks WHERE user_id = $1',
      [userId],
    )
  ).rows.map((r) => r.version_id);

const expectNoLeaks = () => {
  for (const line of logged) expect(line).not.toContain(SECRET_TEXT);
};

describe('indexing a parsed version', () => {
  it('stores page-attributed text and table chunks, then marks it ready and active', async () => {
    const ada = await newUser('ada@example.com');
    const { documentId, versionId } = await parsedVersion(
      ada,
      ['Alpha page one.', '', 'Gamma page three.'],
      [table],
    );

    await indexVersion(ada, versionId);

    const chunks = await chunksOf(versionId);
    expect(
      chunks.map((c) => [
        c.chunk_index,
        c.page_start,
        c.page_end,
        c.source,
        c.table_index,
      ]),
    ).toEqual([
      [0, 1, 1, 'text', null],
      [1, 3, 3, 'text', null], // empty page 2 has no chunk, and keeps its number
      [2, 3, 3, 'table', 0],
    ]);
    expect(chunks[0]?.content).toBe('Alpha page one.');
    expect(chunks[2]?.content).toMatch(
      /^\[Table 1 on page 3\]\nSummary \(generated\): /,
    );
    for (const c of chunks) {
      expect(c).toMatchObject({ user_id: ada, document_id: documentId });
      expect(c.dims).toBe(1536);
    }
    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed.mock.calls[0]?.[0]).toHaveLength(3);

    expect(await versionOf(versionId)).toMatchObject({
      status: 'ready',
      error: null,
      is_active: true,
    });
    expect(await activeChunkVersions(ada)).toEqual([versionId]);
  });

  it('runs after an upload and leaves the library showing ready', async () => {
    const signup = await request(app)
      .post('/auth/signup')
      .send({ email: 'ada@example.com', password: 'correct horse battery' });
    const cookie = String(signup.headers['set-cookie']).split(';')[0] ?? '';
    const res = await request(app)
      .post('/documents')
      .set('Cookie', cookie)
      .set('Content-Type', 'application/pdf')
      .set('X-Filename', 'report.pdf')
      .send(makePdf([['First page'], null, ['Third page']]));
    expect(res.body.document.status).toBe('processing');

    await waitForIndexing();
    const list = await request(app).get('/documents').set('Cookie', cookie);
    expect(list.body.documents[0]).toMatchObject({
      status: 'ready',
      pageCount: 3,
    });
    const { rows } = await pool.query(
      'SELECT page_start, content FROM chunks ORDER BY chunk_index',
    );
    expect(rows).toEqual([
      { page_start: 1, content: 'First page' },
      { page_start: 3, content: 'Third page' },
    ]);
  });
});

describe('indexing failures', () => {
  it('marks the version failed on an embedding error, keeping pages and tables and storing no chunks', async () => {
    const ada = await newUser('ada@example.com');
    const { versionId } = await parsedVersion(
      ada,
      [SECRET_TEXT],
      [{ ...table, pageNumber: 1 }],
    );
    embed.mockRejectedValueOnce(
      new EmbeddingError('The embedding service is unavailable', 'http_503'),
    );

    await indexVersion(ada, versionId);

    expect(await versionOf(versionId)).toMatchObject({
      status: 'failed',
      error:
        'The document could not be indexed: the embedding service is unavailable',
      is_active: false,
      pages: 1, // parsed content stays, for a later retry
      tables: 1,
    });
    expect(await chunksOf(versionId)).toEqual([]);
    expect(logged).toEqual([
      `Indexing failed for version ${versionId}: http_503`,
    ]);
  });

  it('fails safely when no OpenAI key is configured', async () => {
    const real = await vi.importActual<
      typeof import('../modules/indexing/embeddings.js')
    >('../modules/indexing/embeddings.js');
    expect(process.env.OPENAI_API_KEY).toBeUndefined(); // setup-env removes it
    embed.mockImplementationOnce((texts) => real.embedTexts(texts));
    const ada = await newUser('ada@example.com');
    const { versionId } = await parsedVersion(ada, ['Some text.']);

    await indexVersion(ada, versionId);

    expect(await versionOf(versionId)).toMatchObject({
      status: 'failed',
      error: 'The document could not be indexed: embedding is not configured',
      is_active: false,
    });
    expect(await chunksOf(versionId)).toEqual([]);
  });

  it('rolls back every chunk if storing fails part-way, and logs no content', async () => {
    const ada = await newUser('ada@example.com');
    // 201 one-line pages: 201 chunks, more than one INSERT batch of 200
    const pages = Array.from({ length: 201 }, (_, i) =>
      i === 200 ? SECRET_TEXT : `Page ${i + 1}.`,
    );
    const { versionId } = await parsedVersion(ada, pages);
    // The last vector has the wrong size: the second INSERT fails in Postgres
    embed.mockImplementationOnce(async (texts) => {
      const vectors = await fakeEmbed(texts);
      vectors[vectors.length - 1] = [0.1, 0.2];
      return vectors;
    });

    await indexVersion(ada, versionId);

    expect(await chunksOf(versionId)).toEqual([]); // the first 200 were rolled back too
    expect(await versionOf(versionId)).toMatchObject({
      status: 'failed',
      error: 'The document could not be indexed',
      is_active: false,
      pages: 201,
    });
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(
      new RegExp(`^Indexing failed for version ${versionId}: db_\\w+$`),
    );
    expectNoLeaks();
  });
});

describe('duplicate and retried jobs', () => {
  it('stores one set of chunks when two runs race on the same version', async () => {
    const ada = await newUser('ada@example.com');
    const { versionId } = await parsedVersion(ada, ['One.', 'Two.']);

    await Promise.all([
      indexVersion(ada, versionId),
      indexVersion(ada, versionId),
    ]);

    expect((await chunksOf(versionId)).map((c) => c.chunk_index)).toEqual([
      0, 1,
    ]);
    expect(await versionOf(versionId)).toMatchObject({
      status: 'ready',
      is_active: true,
    });
    expect(logged).toEqual([]); // the losing run changes nothing and is not an error
  });

  it('does nothing when a finished or failed version is run again', async () => {
    const ada = await newUser('ada@example.com');
    const ready = await parsedVersion(ada, ['Ready text.']);
    await indexVersion(ada, ready.versionId);
    const failed = await parsedVersion(ada, ['Failed text.']);
    embed.mockRejectedValueOnce(new EmbeddingError('x', 'http_500'));
    await indexVersion(ada, failed.versionId);
    embed.mockClear();

    await indexVersion(ada, ready.versionId);
    await indexVersion(ada, failed.versionId);

    expect(embed).not.toHaveBeenCalled();
    expect(await chunksOf(ready.versionId)).toHaveLength(1);
    expect(await chunksOf(failed.versionId)).toEqual([]);
    expect((await versionOf(failed.versionId)).status).toBe('failed');
  });

  it('queues a version once however often it is enqueued', async () => {
    const ada = await newUser('ada@example.com');
    const { versionId } = await parsedVersion(ada, ['Text.']);

    enqueueIndexing(ada, versionId);
    enqueueIndexing(ada, versionId);
    enqueueIndexing(ada, versionId);
    await waitForIndexing();

    expect(embed).toHaveBeenCalledTimes(1);
    expect(await chunksOf(versionId)).toHaveLength(1);
  });

  it('resumes parsed versions on start, and fails ones never parsed', async () => {
    const ada = await newUser('ada@example.com');
    const bob = await newUser('bob@example.com');
    const a = await parsedVersion(ada, ['Ada text.']);
    const b = await parsedVersion(bob, ['Bob text.']);
    const { versionId: unparsed } = await insertDocument(ada, {
      title: 'u',
      filename: 'u.pdf',
      sha256: '0'.repeat(64),
      data: Buffer.from('%PDF-'),
    });

    expect(await resumePendingIndexing()).toBe(2);
    await waitForIndexing();

    expect((await versionOf(a.versionId)).status).toBe('ready');
    expect((await versionOf(b.versionId)).status).toBe('ready');
    expect((await versionOf(unparsed)).status).toBe('failed');
    // Each user's chunks carry that user's id
    expect((await chunksOf(a.versionId))[0]?.user_id).toBe(ada);
    expect((await chunksOf(b.versionId))[0]?.user_id).toBe(bob);
  });
});

describe('startup recovery of unparsed versions', () => {
  it('fails a just-saved unparsed version and keeps the previous one active', async () => {
    const ada = await newUser('ada@example.com');
    const { documentId, versionId: v1 } = await parsedVersion(ada, [
      'Version one.',
    ]);
    await indexVersion(ada, v1);
    const v2 = await nextVersion(ada, documentId, 2);

    await resumePendingIndexing();
    await waitForIndexing();

    const failed = await versionOf(v2);
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatch(/interrupted/);
    expect((await versionOf(v1)).is_active).toBe(true);
    expect(await activeChunkVersions(ada)).toEqual([v1]);
  });
});

describe('ownership', () => {
  it('does nothing when asked to index another user’s version', async () => {
    const ada = await newUser('ada@example.com');
    const bob = await newUser('bob@example.com');
    const { versionId } = await parsedVersion(ada, [SECRET_TEXT]);

    await indexVersion(bob, versionId);

    expect(embed).not.toHaveBeenCalled();
    expect(await chunksOf(versionId)).toEqual([]);
    expect(await versionOf(versionId)).toMatchObject({
      status: 'processing',
      error: null,
      is_active: false,
    });
  });

  it('shows each user only their own chunks through active_chunks', async () => {
    const ada = await newUser('ada@example.com');
    const bob = await newUser('bob@example.com');
    const a = await parsedVersion(ada, ['Ada text.']);
    const b = await parsedVersion(bob, ['Bob text.']);
    await indexVersion(ada, a.versionId);
    await indexVersion(bob, b.versionId);

    expect(await activeChunkVersions(ada)).toEqual([a.versionId]);
    expect(await activeChunkVersions(bob)).toEqual([b.versionId]);
  });

  it('never deadlocks with a document deleted while it is being indexed', async () => {
    const ada = await newUser('ada@example.com');
    for (let i = 0; i < 5; i++) {
      // Many chunks keep the indexing transaction open long enough to overlap the delete
      const pages = Array.from(
        { length: 300 },
        (_, p) => `Run ${i} page ${p}.`,
      );
      const { documentId, versionId } = await parsedVersion(ada, pages);
      let started!: () => void;
      const embedding = new Promise<void>((r) => (started = r));
      embed.mockImplementationOnce(async (texts) => {
        started();
        return fakeEmbed(texts);
      });
      const job = indexVersion(ada, versionId);
      await embedding;
      // Delete while the job's save transaction holds its row lock and is inserting
      for (let t = 0; t < 500; t++) {
        const { rowCount } = await pool.query(
          `SELECT 1 FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
           WHERE c.relname = 'chunks' AND l.mode = 'RowExclusiveLock'
             AND l.pid <> pg_backend_pid()`,
        );
        if (rowCount) break;
        await new Promise((r) => setTimeout(r, 2));
      }
      await pool.query('DELETE FROM documents WHERE id = $1', [documentId]);
      await job;
      expect(await chunksOf(versionId)).toEqual([]);
    }
    expect(logged).toEqual([]); // no deadlock, and a deleted version is not an error
  }, 60_000);

  it('removes chunks when their document is deleted', async () => {
    const ada = await newUser('ada@example.com');
    const { documentId, versionId } = await parsedVersion(ada, ['Text.']);
    await indexVersion(ada, versionId);
    await pool.query('DELETE FROM documents WHERE id = $1', [documentId]);
    expect(await chunksOf(versionId)).toEqual([]);
  });
});

describe('replacing a version', () => {
  it('keeps the previous version active until the new one is fully indexed', async () => {
    const ada = await newUser('ada@example.com');
    const { documentId, versionId: v1 } = await parsedVersion(ada, [
      'Version one.',
    ]);
    await indexVersion(ada, v1);

    // v2 is parsed but not yet indexed: v1 is still the searchable one
    const v2 = await nextVersion(ada, documentId, 2, ['Version two.']);
    expect(await activeChunkVersions(ada)).toEqual([v1]);

    // v2 fails to embed: v1 stays active
    embed.mockRejectedValueOnce(new EmbeddingError('x', 'http_503'));
    await indexVersion(ada, v2);
    expect((await versionOf(v2)).status).toBe('failed');
    expect((await versionOf(v1)).is_active).toBe(true);
    expect(await activeChunkVersions(ada)).toEqual([v1]);

    // v3 succeeds: it replaces v1 in one step
    const v3 = await nextVersion(ada, documentId, 3, ['Version three.']);
    await indexVersion(ada, v3);
    expect((await versionOf(v1)).is_active).toBe(false);
    expect((await versionOf(v3)).is_active).toBe(true);
    expect(await activeChunkVersions(ada)).toEqual([v3]);
  });
});
