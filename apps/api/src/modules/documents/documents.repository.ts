import { pool } from '../../db.js';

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
): Promise<DocumentSummary> {
  const { rows } = await pool.query<DocumentSummary>(
    `WITH d AS (
       INSERT INTO documents (user_id, title) VALUES ($1, $2)
       RETURNING id, user_id, title, created_at
     ), v AS (
       INSERT INTO document_versions
         (document_id, user_id, version_number, filename, mime_type, size_bytes, sha256, file_data)
       SELECT id, user_id, 1, $3, 'application/pdf', octet_length($5::bytea), $4, $5 FROM d
       RETURNING filename, size_bytes, status
     )
     SELECT ${summaryColumns} FROM d, v`,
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
