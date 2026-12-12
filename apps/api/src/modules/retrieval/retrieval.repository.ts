import { pool } from '../../db.js';

/** How many chunks each of the two searches contributes. */
export const CANDIDATES_PER_SEARCH = 30;
/** Reciprocal Rank Fusion constant (Cormack et al., 2009). */
export const RRF_K = 60;

export type ChunkHit = {
  chunkId: string; // bigint
  documentId: string;
  versionId: string;
  versionNumber: number;
  title: string;
  filename: string;
  sha256: string;
  /** Physical page, 1-based. */
  pageNumber: number;
  chunkIndex: number;
  source: 'text' | 'table';
  tableIndex: number | null;
  tableHeaders: string[] | null;
  content: string;
  score: number;
  vectorRank: number | null;
  /** Cosine distance; null when only the keyword search found the chunk. */
  distance: number | null;
  keywordRank: number | null;
};

/**
 * Hybrid search over the user's active chunks: the nearest by cosine distance
 * and the best full-text matches, fused by rank (RRF), since the two scores are
 * not comparable. One statement, so both searches see the same versions.
 * A file uploaded more than once is searched once. Best first.
 * Without an embedding, only the keyword search runs.
 */
// shortcut: the HNSW index filters by user after the scan; pgvector's iterative
// scan (on by default) continues only up to hnsw.max_scan_tuples (20,000), so
// with far more chunks than that, switch to an exact or per-user search.
export async function searchChunks(
  userId: string,
  queryEmbedding: number[] | null,
  queryText: string,
): Promise<ChunkHit[]> {
  // Keywords match ANY word: requiring all of them misses natural questions.
  // plainto_tsquery sanitises the input; a query of stop words matches nothing.
  const { rows } = await pool.query<ChunkHit>(
    `WITH q AS (
       SELECT replace(plainto_tsquery('english', $3)::text, ' & ', ' | ')::tsquery AS terms
     ), u AS (
       -- The oldest active copy of each file, chosen before either LIMIT so
       -- identical uploads cannot fill the candidate lists.
       SELECT DISTINCT ON (sha256) id FROM document_versions
       WHERE user_id = $1 AND is_active
       ORDER BY sha256, created_at, id
     ), v AS (
       SELECT id, distance, row_number() OVER (ORDER BY distance, id) AS rank
       FROM (
         SELECT id, embedding <=> $2::vector AS distance FROM active_chunks
         WHERE user_id = $1 AND version_id IN (SELECT id FROM u)
           -- or a null embedding would return arbitrary rows as "nearest"
           AND $2::vector IS NOT NULL
         ORDER BY embedding <=> $2::vector LIMIT $4
       ) nearest
     ), k AS (
       SELECT id, row_number() OVER (ORDER BY relevance DESC, id) AS rank
       FROM (
         SELECT c.id, ts_rank_cd(c.tsv, q.terms, 1) AS relevance
         FROM active_chunks c, q
         WHERE c.user_id = $1 AND c.tsv @@ q.terms
           AND c.version_id IN (SELECT id FROM u)
         ORDER BY relevance DESC, c.id LIMIT $4
       ) matching
     ), f AS (
       SELECT id, v.distance, v.rank AS vector_rank, k.rank AS keyword_rank,
         coalesce(1.0 / ($5 + v.rank), 0) + coalesce(1.0 / ($5 + k.rank), 0) AS score
       FROM v FULL JOIN k USING (id)
     )
     SELECT c.id AS "chunkId", c.document_id AS "documentId", c.version_id AS "versionId",
       ver.version_number AS "versionNumber", d.title, ver.filename, ver.sha256,
       c.page_start AS "pageNumber", c.chunk_index AS "chunkIndex", c.source,
       c.table_index AS "tableIndex", t.headers AS "tableHeaders", c.content,
       f.score::float8 AS score, f.vector_rank::int AS "vectorRank", f.distance,
       f.keyword_rank::int AS "keywordRank"
     FROM f
     JOIN active_chunks c ON c.id = f.id AND c.user_id = $1
     JOIN document_versions ver ON ver.id = c.version_id AND ver.user_id = $1
     JOIN documents d ON d.id = c.document_id AND d.user_id = $1
     LEFT JOIN document_tables t ON t.version_id = c.version_id
       AND t.page_number = c.page_start AND t.table_index = c.table_index
       AND t.user_id = $1
     ORDER BY f.score DESC, c.document_id, c.chunk_index`,
    [
      userId,
      queryEmbedding && `[${queryEmbedding.join(',')}]`,
      queryText,
      CANDIDATES_PER_SEARCH,
      RRF_K,
    ],
  );
  return rows;
}
