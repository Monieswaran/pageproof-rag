-- Chunks now come from two sources: page text, or a detected table (labelled,
-- with its generated summary). Both carry the physical page in page_start/page_end.
-- table_index points at document_tables (version_id, page_start, table_index).

ALTER TABLE chunks
  ADD COLUMN source text NOT NULL DEFAULT 'text' CHECK (source IN ('text', 'table')),
  ADD COLUMN table_index integer CHECK (table_index >= 0),
  ADD CONSTRAINT chunks_table_index_matches_source
    CHECK ((source = 'table') = (table_index IS NOT NULL));

-- The view's c.* column list was fixed at creation: recreate it to include the new columns.
DROP VIEW active_chunks;
CREATE VIEW active_chunks AS
  SELECT c.*
  FROM chunks c
  JOIN document_versions v ON v.id = c.version_id
  WHERE v.is_active;
