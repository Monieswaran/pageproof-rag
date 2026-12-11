import { pool } from '../../db.js';

/** List/upload metadata. Never includes file_data. */
export type DocumentSummary = {
  id: string;
  title: string;
  filename: string;
  sizeBytes: number;
  status: 'processing' | 'ready' | 'failed';
  /** Why processing failed, safe to show; null otherwise. */
  error: string | null;
  pageCount: number | null;
  createdAt: Date;
};

const summaryColumns = `d.id, d.title, v.filename, v.size_bytes AS "sizeBytes",
  v.status, v.error, v.page_count AS "pageCount", d.created_at AS "createdAt"`;

/** Creates the document and its first version in one statement, so neither exists without the other. */
export async function insertDocument(
  userId: string,
  doc: { title: string; filename: string; sha256: string; data: Buffer },
): Promise<DocumentSummary & { versionId: string }> {
  const { rows } = await pool.query<DocumentSummary & { versionId: string }>(
    `WITH d AS (
       INSERT INTO documents (user_id, title) VALUES ($1, $2)
       RETURNING id, user_id, title, created_at
     ), v AS (
       INSERT INTO document_versions
         (document_id, user_id, version_number, filename, mime_type, size_bytes, sha256, file_data)
       SELECT id, user_id, 1, $3, 'application/pdf', octet_length($5::bytea), $4, $5 FROM d
       RETURNING id, filename, size_bytes, status, error, page_count
     )
     SELECT ${summaryColumns}, v.id AS "versionId" FROM d, v`,
    [userId, doc.title, doc.filename, doc.sha256, doc.data],
  );
  const [row] = rows;
  if (!row) throw new Error('INSERT ... RETURNING returned no row');
  return row;
}

/** The user's documents, newest first, each with its latest version's metadata. */
export async function listDocuments(
  userId: string,
): Promise<DocumentSummary[]> {
  const { rows } = await pool.query<DocumentSummary>(
    `SELECT ${summaryColumns}
     FROM documents d
     JOIN LATERAL (
       SELECT filename, size_bytes, status, error, page_count FROM document_versions
       WHERE document_id = d.id AND user_id = d.user_id
       ORDER BY version_number DESC LIMIT 1
     ) v ON true
     WHERE d.user_id = $1
     ORDER BY d.created_at DESC, d.id`,
    [userId],
  );
  return rows;
}

/**
 * Stores every page and marks the version 'ready' in one transaction, so a
 * version is never 'ready' without its pages, nor left with some of them.
 * Pages are sent as two arrays: one statement whatever the page count.
 */
export async function saveVersionPages(
  userId: string,
  versionId: string,
  pages: string[],
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO document_pages (version_id, document_id, user_id, page_number, content)
       SELECT v.id, v.document_id, v.user_id, p.page_number, p.content
       FROM document_versions v,
            unnest($3::int[], $4::text[]) AS p (page_number, content)
       WHERE v.id = $1 AND v.user_id = $2`,
      [versionId, userId, pages.map((_, i) => i + 1), pages],
    );
    const { rowCount } = await client.query(
      `UPDATE document_versions SET status = 'ready', error = NULL, page_count = $3
       WHERE id = $1 AND user_id = $2 AND status = 'processing'`,
      [versionId, userId, pages.length],
    );
    if (rowCount !== 1)
      throw new Error(`Version ${versionId} is not processing`);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function markVersionFailed(
  userId: string,
  versionId: string,
  error: string,
): Promise<void> {
  await pool.query(
    `UPDATE document_versions SET status = 'failed', error = $3
     WHERE id = $1 AND user_id = $2 AND status = 'processing'`,
    [versionId, userId, error],
  );
}
