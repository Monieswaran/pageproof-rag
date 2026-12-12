import { pool } from '../../db.js';
import type { Chunk, PageText } from './chunking.js';

const INSERT_BATCH = 200; // chunks per INSERT: ~1536 numbers each, keep statements small

/** The version, if it is the user's, still processing and already parsed. */
export async function findIndexableVersion(
  userId: string,
  versionId: string,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    `SELECT 1 FROM document_versions
     WHERE id = $1 AND user_id = $2 AND status = 'processing' AND page_count IS NOT NULL`,
    [versionId, userId],
  );
  return rowCount === 1;
}

export async function listVersionPages(
  userId: string,
  versionId: string,
): Promise<PageText[]> {
  const { rows } = await pool.query<PageText>(
    `SELECT page_number AS "pageNumber", content FROM document_pages
     WHERE version_id = $1 AND user_id = $2
     ORDER BY page_number`,
    [versionId, userId],
  );
  return rows;
}

/**
 * Fails versions a crash left unparsed: 'processing' with no page count, so
 * nothing will ever index them. Across all users, like listPendingVersions.
 * Returns the count.
 */
// shortcut: assumes one API process per database and runs before it accepts
// requests. Another process's in-flight parse would be failed too (it rolls
// back cleanly and the user uploads again); needs an owner or lease column
// before there are several instances.
export async function failOrphanedVersions(): Promise<number> {
  const { rowCount } = await pool.query(
    `UPDATE document_versions
     SET status = 'failed',
         error = 'Processing was interrupted. Please upload the file again.'
     WHERE status = 'processing' AND page_count IS NULL`,
  );
  return rowCount ?? 0;
}

/**
 * Versions left 'processing' after parsing, e.g. by a restart mid-job.
 * Across all users, like failOrphanedVersions: each row carries its user_id,
 * and every later step filters by it.
 */
export async function listPendingVersions(): Promise<
  { versionId: string; userId: string }[]
> {
  const { rows } = await pool.query<{ versionId: string; userId: string }>(
    `SELECT id AS "versionId", user_id AS "userId" FROM document_versions
     WHERE status = 'processing' AND page_count IS NOT NULL
     ORDER BY created_at`,
  );
  return rows;
}

/**
 * In one transaction: stores every chunk with its embedding, marks the version
 * 'ready' and activates it. The previous active version stays active until this
 * commits. Returns false, changing nothing, if the version is gone, not the
 * user's, or no longer processing (another run finished it first).
 */
export async function saveChunksAndActivate(
  userId: string,
  versionId: string,
  chunks: Chunk[],
  vectors: number[][],
): Promise<boolean> {
  if (chunks.length !== vectors.length)
    throw new Error('Each chunk needs exactly one embedding');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Lock the document before the version: the same order as DELETE FROM
    // documents (and activate_document_version), so the two cannot deadlock.
    await client.query(
      `SELECT 1 FROM documents d
       JOIN document_versions v ON v.document_id = d.id AND v.user_id = d.user_id
       WHERE v.id = $1 AND v.user_id = $2
       FOR UPDATE OF d`,
      [versionId, userId],
    );
    const { rowCount } = await client.query(
      `SELECT 1 FROM document_versions
       WHERE id = $1 AND user_id = $2 AND status = 'processing' AND page_count IS NOT NULL
       FOR UPDATE`,
      [versionId, userId],
    );
    if (rowCount !== 1) {
      await client.query('ROLLBACK');
      return false;
    }
    // A retried run replaces, never duplicates (none should exist while processing)
    await client.query(
      'DELETE FROM chunks WHERE version_id = $1 AND user_id = $2',
      [versionId, userId],
    );
    for (let i = 0; i < chunks.length; i += INSERT_BATCH) {
      const batch = chunks.slice(i, i + INSERT_BATCH);
      await client.query(
        `INSERT INTO chunks (user_id, document_id, version_id, chunk_index,
           page_start, page_end, content, embedding, source, table_index)
         SELECT v.user_id, v.document_id, v.id, c.chunk_index,
           c.page_number, c.page_number, c.content, c.embedding::vector, c.source, c.table_index
         FROM document_versions v,
              unnest($3::int[], $4::int[], $5::text[], $6::text[], $7::text[], $8::int[])
                AS c (chunk_index, page_number, content, embedding, source, table_index)
         WHERE v.id = $1 AND v.user_id = $2`,
        [
          versionId,
          userId,
          batch.map((c) => c.chunkIndex),
          batch.map((c) => c.pageNumber),
          batch.map((c) => c.content),
          vectors.slice(i, i + INSERT_BATCH).map((v) => `[${v.join(',')}]`),
          batch.map((c) => c.source),
          batch.map((c) => c.tableIndex),
        ],
      );
    }
    await client.query(
      `UPDATE document_versions SET status = 'ready', error = NULL
       WHERE id = $1 AND user_id = $2`,
      [versionId, userId],
    );
    await client.query('SELECT activate_document_version($1, $2)', [
      versionId,
      userId,
    ]);
    await client.query('COMMIT');
    return true;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
