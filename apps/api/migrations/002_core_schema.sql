-- Core schema: users, documents, versions, chunks, chats, messages.
--
-- Ownership: every user-owned row carries user_id, and composite foreign keys
-- (parent_id, user_id) -> parent (id, user_id) make it impossible for a child
-- row to belong to a different user than its parent.
--
-- Deletion: deleting a user, document or version cascades to everything below it.

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 320),
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE documents (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title      text NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, user_id)
);
CREATE INDEX documents_user_id_idx ON documents (user_id);

-- A version stays inactive until its processing is 'ready'; activation is done
-- with activate_document_version() so the previous active version is kept until then.
CREATE TABLE document_versions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id    uuid NOT NULL,
  user_id        uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number > 0),
  filename       text NOT NULL CHECK (length(filename) BETWEEN 1 AND 255),
  mime_type      text NOT NULL CHECK (mime_type = 'application/pdf'),
  size_bytes     integer NOT NULL CHECK (size_bytes > 0),
  sha256         text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  file_data      bytea NOT NULL,
  page_count     integer CHECK (page_count > 0),
  status         text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'ready', 'failed')),
  error          text,
  is_active      boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (document_id, user_id) REFERENCES documents (id, user_id) ON DELETE CASCADE,
  UNIQUE (document_id, version_number),
  UNIQUE (id, document_id, user_id),
  CHECK (size_bytes = octet_length(file_data)),
  CHECK (NOT is_active OR status = 'ready')
);
-- At most one active version per document
CREATE UNIQUE INDEX document_versions_one_active_idx ON document_versions (document_id) WHERE is_active;

-- text-embedding-3-small produces 1536-dimension vectors
CREATE TABLE chunks (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     uuid NOT NULL,
  document_id uuid NOT NULL,
  version_id  uuid NOT NULL,
  chunk_index integer NOT NULL CHECK (chunk_index >= 0),
  page_start  integer NOT NULL CHECK (page_start >= 1),
  page_end    integer NOT NULL,
  content     text NOT NULL CHECK (length(content) > 0),
  embedding   vector(1536) NOT NULL,
  tsv         tsvector GENERATED ALWAYS AS (to_tsvector('english'::regconfig, content)) STORED,
  FOREIGN KEY (version_id, document_id, user_id)
    REFERENCES document_versions (id, document_id, user_id) ON DELETE CASCADE,
  UNIQUE (version_id, chunk_index),
  CHECK (page_end >= page_start)
);
CREATE INDEX chunks_user_id_idx ON chunks (user_id);
CREATE INDEX chunks_embedding_idx ON chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX chunks_tsv_idx ON chunks USING gin (tsv);

-- Retrieval reads from this view so chunks of inactive versions are never searched.
CREATE VIEW active_chunks AS
  SELECT c.*
  FROM chunks c
  JOIN document_versions v ON v.id = c.version_id
  WHERE v.is_active;

CREATE TABLE chats (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title      text NOT NULL DEFAULT 'New chat' CHECK (length(title) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, user_id)
);
CREATE INDEX chats_user_id_idx ON chats (user_id);

-- citations is a JSON snapshot (not a FK to chunks) so deleting a document
-- does not delete chat history.
CREATE TABLE messages (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id    uuid NOT NULL,
  user_id    uuid NOT NULL,
  role       text NOT NULL CHECK (role IN ('user', 'assistant')),
  content    text NOT NULL,
  citations  jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(citations) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (chat_id, user_id) REFERENCES chats (id, user_id) ON DELETE CASCADE
);
CREATE INDEX messages_chat_id_created_at_idx ON messages (chat_id, created_at);

-- Atomically make a 'ready' version the active one for its document.
-- The partial unique index cannot be deferred, so the old version is
-- deactivated before the new one is activated; any failure rolls back both,
-- leaving the previous active version in place.
CREATE FUNCTION activate_document_version(p_version_id uuid, p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_document_id uuid;
BEGIN
  SELECT document_id INTO v_document_id
  FROM document_versions
  WHERE id = p_version_id AND user_id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'document version % not found for user', p_version_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- Serialize concurrent activations of versions of the same document
  PERFORM 1 FROM documents WHERE id = v_document_id FOR UPDATE;

  UPDATE document_versions SET is_active = false
  WHERE document_id = v_document_id AND is_active AND id <> p_version_id;

  UPDATE document_versions SET is_active = true
  WHERE id = p_version_id AND status = 'ready';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'document version % is not ready', p_version_id
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;
