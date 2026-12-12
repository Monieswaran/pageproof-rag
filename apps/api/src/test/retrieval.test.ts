import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import {
  insertDocument,
  markVersionFailed,
  saveVersionPages,
} from '../modules/documents/documents.repository.js';
import type { PageTable } from '../modules/documents/pdf-tables.js';
import { EMBEDDING_DIMENSIONS } from '../modules/indexing/embeddings.js';
import { saveChunksAndActivate } from '../modules/indexing/indexing.repository.js';
import {
  CANDIDATES_PER_SEARCH,
  RRF_K,
  searchChunks,
} from '../modules/retrieval/retrieval.repository.js';
import { mergeByPage } from '../modules/retrieval/retrieval.service.js';

beforeEach(async () => {
  await pool.query('TRUNCATE users CASCADE');
});
afterAll(async () => {
  await pool.end();
});

/** A vector `distance`-ordered from axis(0): the larger `off`, the farther. */
const near = (off: number) =>
  Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) =>
    i === 0 ? 1 : i === 1 ? off : 0,
  );
const QUERY = near(0);

type Spec = {
  content: string;
  off: number;
  page?: number;
  table?: PageTable;
};

async function newUser(email: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id",
    [email],
  );
  return rows[0]?.id ?? '';
}

/** Pages, chunks and activation through the same calls indexing uses. */
async function index(userId: string, versionId: string, specs: Spec[]) {
  const pages = Math.max(...specs.map((s) => s.page ?? 1));
  await saveVersionPages(
    userId,
    versionId,
    Array.from({ length: pages }, () => 'page'),
    { tables: specs.flatMap((s) => (s.table ? [s.table] : [])), warnings: [] },
  );
  const saved = await saveChunksAndActivate(
    userId,
    versionId,
    specs.map((s, chunkIndex) => ({
      chunkIndex,
      pageNumber: s.page ?? 1,
      source: s.table ? 'table' : 'text',
      tableIndex: s.table?.tableIndex ?? null,
      content: s.content,
    })),
    specs.map((s) => near(s.off)),
  );
  expect(saved).toBe(true);
}

async function newDocument(
  userId: string,
  specs: Spec[],
  title = 'report',
  sha256 = 'a'.repeat(64), // one user's documents with the same hash are copies
) {
  const { id: documentId, versionId } = await insertDocument(userId, {
    title,
    filename: `${title}.pdf`,
    sha256,
    data: Buffer.from('%PDF-'),
  });
  await index(userId, versionId, specs);
  return { documentId, versionId };
}

/** A further version of a document, not yet parsed or indexed. */
async function nextVersion(userId: string, documentId: string, n: number) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO document_versions
       (document_id, user_id, version_number, filename, mime_type, size_bytes, sha256, file_data)
     VALUES ($1, $2, $3, 'report.pdf', 'application/pdf', 5, $4, '%PDF-'::bytea)
     RETURNING id`,
    [documentId, userId, n, 'b'.repeat(64)],
  );
  return rows[0]?.id ?? '';
}

const contents = async (userId: string, text: string) =>
  (await searchChunks(userId, QUERY, text)).map((h) => h.content);

describe('ranking', () => {
  it('ranks by vector similarity when no word matches', async () => {
    const ada = await newUser('ada@example.com');
    await newDocument(ada, [
      { content: 'far', off: 3 },
      { content: 'closest', off: 0 },
      { content: 'middle', off: 1 },
    ]);

    const hits = await searchChunks(ada, QUERY, 'zeppelin');

    expect(hits.map((h) => h.content)).toEqual(['closest', 'middle', 'far']);
    expect(hits.map((h) => h.vectorRank)).toEqual([1, 2, 3]);
    expect(hits.every((h) => h.keywordRank === null)).toBe(true);
    expect(hits[0]?.distance).toBeCloseTo(0);
  });

  it('finds keyword matches from any word of a question, with stemming', async () => {
    const ada = await newUser('ada@example.com');
    // More unrelated chunks closer in meaning than the vector search returns
    await newDocument(ada, [
      ...Array.from({ length: CANDIDATES_PER_SEARCH }, (_, i) => ({
        content: `filler ${i}`,
        off: 0.1,
      })),
      { content: 'Revenues rose sharply.', off: 9 },
    ]);

    const hits = await searchChunks(
      ada,
      QUERY,
      'What was the total revenue in Antarctica?',
    );

    const match = hits.find((h) => h.content === 'Revenues rose sharply.');
    expect(match).toMatchObject({
      keywordRank: 1,
      vectorRank: null,
      distance: null,
    });
  });

  it('puts a chunk found by both searches above one found by a single search', async () => {
    const ada = await newUser('ada@example.com');
    await newDocument(ada, [
      { content: 'closest in meaning', off: 0 },
      { content: 'kettle warranty', off: 1 },
    ]);

    const [first, second] = await searchChunks(ada, QUERY, 'kettle');

    expect(first?.content).toBe('kettle warranty');
    expect(first?.score).toBeCloseTo(1 / (RRF_K + 2) + 1 / (RRF_K + 1));
    expect(second?.score).toBeCloseTo(1 / (RRF_K + 1));
  });

  it('falls back to vector results for stop words, and accepts query syntax', async () => {
    const ada = await newUser('ada@example.com');
    await newDocument(ada, [{ content: 'what is it', off: 1 }]);

    for (const text of ['what is it?', "a&b | c:* (x) 'quoted' !!", '']) {
      const hits = await searchChunks(ada, QUERY, text);
      expect(hits).toHaveLength(1);
      expect(hits[0]?.keywordRank).toBeNull();
    }
  });
});

describe('keyword only', () => {
  it('returns just the word matches, with no vector ranks', async () => {
    const ada = await newUser('ada@example.com');
    await newDocument(ada, [
      { content: 'kettle warranty', off: 1 },
      { content: 'closest in meaning', off: 0 },
    ]);

    const hits = await searchChunks(ada, null, 'kettle');

    expect(hits.map((h) => h.content)).toEqual(['kettle warranty']);
    expect(hits[0]).toMatchObject({ vectorRank: null, distance: null });
    expect(await searchChunks(ada, null, 'what is it?')).toEqual([]);
  });
});

describe('source metadata', () => {
  it('returns what a citation needs, including table headers', async () => {
    const ada = await newUser('ada@example.com');
    const table: PageTable = {
      pageNumber: 2,
      tableIndex: 0,
      headers: ['Region', 'Q1'],
      rows: [['North', '1,200']],
      summary: 'A table.',
    };
    const { documentId, versionId } = await newDocument(ada, [
      { content: 'Intro text', off: 1 },
      { content: 'Region | Q1\nNorth | 1,200', off: 0, page: 2, table },
    ]);

    const [hit, text] = await searchChunks(ada, QUERY, 'north');

    expect(hit).toMatchObject({
      documentId,
      versionId,
      versionNumber: 1,
      title: 'report',
      filename: 'report.pdf',
      sha256: 'a'.repeat(64),
      pageNumber: 2,
      chunkIndex: 1,
      source: 'table',
      tableIndex: 0,
      tableHeaders: ['Region', 'Q1'],
    });
    expect(hit?.chunkId).toMatch(/^\d+$/);
    expect(text).toMatchObject({
      source: 'text',
      tableIndex: null,
      tableHeaders: null,
    });
  });
});

describe('merged pages', () => {
  it('puts a page’s text and table hits in one result', async () => {
    const ada = await newUser('ada@example.com');
    const table: PageTable = {
      pageNumber: 1,
      tableIndex: 0,
      headers: ['Region'],
      rows: [['North']],
      summary: 'A table.',
    };
    await newDocument(ada, [
      { content: 'Intro text', off: 1 },
      { content: 'Region\nNorth', off: 0, table },
    ]);

    const pages = mergeByPage(await searchChunks(ada, QUERY, 'north'));

    expect(pages).toHaveLength(1);
    expect(pages[0]?.content).toBe('Intro text\n\nRegion\nNorth');
    expect(pages[0]?.chunks.map((c) => c.tableHeaders)).toEqual([
      null,
      ['Region'],
    ]);
  });
});

describe('only active versions', () => {
  it('serves the old version until the new one is ready, then only the new one', async () => {
    const ada = await newUser('ada@example.com');
    const { documentId } = await newDocument(ada, [
      { content: 'kettle one', off: 1 },
    ]);

    const failed = await nextVersion(ada, documentId, 2);
    await saveVersionPages(ada, failed, ['page'], {
      tables: [],
      warnings: [],
    });
    expect(await contents(ada, 'kettle')).toEqual(['kettle one']); // processing
    await markVersionFailed(ada, failed, 'x');
    expect(await contents(ada, 'kettle')).toEqual(['kettle one']); // failed

    const v3 = await nextVersion(ada, documentId, 3);
    await index(ada, v3, [{ content: 'kettle three', off: 1 }]);
    expect(await contents(ada, 'kettle')).toEqual(['kettle three']);
  });

  it('returns nothing for a deleted document', async () => {
    const ada = await newUser('ada@example.com');
    const { documentId } = await newDocument(ada, [
      { content: 'kettle', off: 0 },
    ]);

    await pool.query('DELETE FROM documents WHERE id = $1 AND user_id = $2', [
      documentId,
      ada,
    ]);

    expect(await contents(ada, 'kettle')).toEqual([]);
  });
});

describe('identical uploads', () => {
  it('searches one copy, leaving room for other documents', async () => {
    const ada = await newUser('ada@example.com');
    // Three copies of these would overfill the candidates; one copy does not
    const copy: Spec[] = Array.from(
      { length: CANDIDATES_PER_SEARCH / 2 },
      (_, i) => ({ content: `kettle ${i}`, off: 0 }),
    );
    const first = await newDocument(ada, copy, 'first');
    await newDocument(ada, copy, 'second');
    await newDocument(ada, copy, 'third');
    const other = await newDocument(
      ada,
      [{ content: 'teapot', off: 1 }],
      'other',
      'b'.repeat(64),
    );

    const hits = await searchChunks(ada, QUERY, 'zeppelin');

    expect(hits).toHaveLength(copy.length + 1);
    expect(new Set(hits.map((h) => h.documentId))).toEqual(
      new Set([first.documentId, other.documentId]),
    );
  });

  it('falls back to the next copy when the first is deleted', async () => {
    const ada = await newUser('ada@example.com');
    const first = await newDocument(ada, [{ content: 'kettle', off: 0 }]);
    const second = await newDocument(ada, [{ content: 'kettle', off: 0 }]);

    await pool.query('DELETE FROM documents WHERE id = $1 AND user_id = $2', [
      first.documentId,
      ada,
    ]);

    const hits = await searchChunks(ada, QUERY, 'kettle');
    expect(hits.map((h) => h.documentId)).toEqual([second.documentId]);
  });

  it('ignores a replaced version when picking the copy', async () => {
    const ada = await newUser('ada@example.com');
    const { documentId } = await newDocument(ada, [
      { content: 'kettle old', off: 0 },
    ]);
    const v2 = await nextVersion(ada, documentId, 2); // another hash
    await index(ada, v2, [{ content: 'kettle new', off: 0 }]);
    await newDocument(ada, [{ content: 'kettle old', off: 0 }]); // v1's hash

    expect((await contents(ada, 'kettle')).sort()).toEqual([
      'kettle new',
      'kettle old',
    ]);
  });

  it('picks the copy among the user’s own uploads only', async () => {
    const bob = await newUser('bob@example.com');
    const ada = await newUser('ada@example.com');
    await newDocument(bob, [{ content: 'kettle', off: 0 }]); // older, same hash
    const own = await newDocument(ada, [{ content: 'kettle', off: 0 }]);

    const hits = await searchChunks(ada, QUERY, 'kettle');
    expect(hits.map((h) => h.documentId)).toEqual([own.documentId]);
  });
});

describe('cross-user isolation', () => {
  it('never returns another user’s chunks, however close or matching', async () => {
    const ada = await newUser('ada@example.com');
    const bob = await newUser('bob@example.com');
    const eve = await newUser('eve@example.com');
    await newDocument(ada, [{ content: 'kettle of ada', off: 5 }]);
    // Enough of Bob's closer, matching chunks to fill both candidate lists
    await newDocument(
      bob,
      Array.from({ length: CANDIDATES_PER_SEARCH + 5 }, (_, i) => ({
        content: `kettle kettle kettle of bob ${i}`, // outranks Ada's
        off: 0,
      })),
    );

    const hits = await searchChunks(ada, QUERY, 'kettle');

    expect(hits.map((h) => h.content)).toEqual(['kettle of ada']);
    expect(hits[0]).toMatchObject({ vectorRank: 1, keywordRank: 1 });
    expect(await contents(eve, 'kettle')).toEqual([]);
  });
});
