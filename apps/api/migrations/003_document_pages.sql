-- Extracted text of each PDF page, one row per physical page (1-based).
-- Every page is stored, empty ones as '', so page numbers stay contiguous and
-- later chunking can cite the page a passage came from.
-- Rows are written in the same transaction that marks the version 'ready',
-- so a failed version never has pages.

CREATE TABLE document_pages (
  version_id  uuid NOT NULL,
  document_id uuid NOT NULL,
  user_id     uuid NOT NULL,
  page_number integer NOT NULL CHECK (page_number >= 1),
  content     text NOT NULL,
  PRIMARY KEY (version_id, page_number),
  FOREIGN KEY (version_id, document_id, user_id)
    REFERENCES document_versions (id, document_id, user_id) ON DELETE CASCADE
);
CREATE INDEX document_pages_user_id_idx ON document_pages (user_id);
