import type pg from 'pg';
import { pool } from '../../db.js';
import type { PageTable, TableScan } from './pdf-tables.js';

/** List/upload metadata. Never includes file_data. */
export type DocumentSummary = {
  id: string;
  title: string;
  filename: string;
  sizeBytes: number;
  status: 'processing' | 'ready' | 'failed';
  createdAt: Date;
};

const summaryColumns = `d.id, d.title, v.filename, v.size_bytes AS "sizeBytes",
  v.status, d.created_at AS "createdAt"`;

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
       RETURNING id, filename, size_bytes, status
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
       SELECT filename, size_bytes, status FROM document_versions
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
 * Stores a version's tables and table warnings in one statement, so it is
 * atomic on its own and can also run inside a caller's transaction (`db`).
 * Throws if the version does not belong to the user.
 */
export async function saveVersionTables(
  userId: string,
  versionId: string,
  scan: TableScan,
  db: pg.Pool | pg.PoolClient = pool,
): Promise<void> {
  const { rowCount } = await db.query(
    `WITH v AS (
       SELECT id, document_id, user_id FROM document_versions
       WHERE id = $1 AND user_id = $2
     ), t AS (
       INSERT INTO document_tables
         (version_id, document_id, user_id, page_number, table_index, headers, data_rows, summary)
       SELECT v.id, v.document_id, v.user_id, t."pageNumber", t."tableIndex", t.headers, t.rows, t.summary
       FROM v, jsonb_to_recordset($3::jsonb)
         AS t ("pageNumber" int, "tableIndex" int, headers jsonb, rows jsonb, summary text)
     )
     UPDATE document_versions SET table_warnings = $4
     WHERE id = (SELECT id FROM v)`,
    [versionId, userId, JSON.stringify(scan.tables), scan.warnings],
  );
  if (rowCount !== 1)
    throw new Error(`Version ${versionId} not found for user`);
}

/** The tables of one of the user's versions, in page order. */
export async function listVersionTables(
  userId: string,
  versionId: string,
): Promise<PageTable[]> {
  const { rows } = await pool.query<PageTable>(
    `SELECT page_number AS "pageNumber", table_index AS "tableIndex",
       headers, data_rows AS rows, summary
     FROM document_tables
     WHERE version_id = $1 AND user_id = $2
     ORDER BY page_number, table_index`,
    [versionId, userId],
  );
  return rows;
}
