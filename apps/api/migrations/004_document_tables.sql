-- Tables found in a version's PDF, kept as structure rather than flattened text:
-- headers is a JSON array of strings, data_rows a JSON array of rows, each a
-- JSON array of strings aligned to headers ('' for an empty cell).
-- page_number is the physical page (1-based), the same numbering as document_pages.
-- summary is a short generated description of the table, for retrieval.

CREATE TABLE document_tables (
  version_id  uuid NOT NULL,
  document_id uuid NOT NULL,
  user_id     uuid NOT NULL,
  page_number integer NOT NULL CHECK (page_number >= 1),
  table_index integer NOT NULL CHECK (table_index >= 0),
  headers     jsonb NOT NULL CHECK (jsonb_typeof(headers) = 'array'),
  data_rows   jsonb NOT NULL CHECK (jsonb_typeof(data_rows) = 'array'),
  summary     text NOT NULL CHECK (length(summary) > 0),
  PRIMARY KEY (version_id, page_number, table_index),
  FOREIGN KEY (version_id, document_id, user_id)
    REFERENCES document_versions (id, document_id, user_id) ON DELETE CASCADE
);
CREATE INDEX document_tables_user_id_idx ON document_tables (user_id);

-- Regions that looked like tables but could not be structured reliably, as
-- notes for the user; their text stays in the page text.
ALTER TABLE document_versions
  ADD COLUMN table_warnings text[] NOT NULL DEFAULT '{}';
