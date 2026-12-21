# PageProof — Chat With Your Documents (RAG)

A RAG app for chatting with your PDFs, built in ~4 days. A pnpm monorepo:

- `apps/web`: Next.js 16 (App Router), React 19, Tailwind CSS v4, TypeScript
- `apps/api`: Express 5, Node.js, TypeScript (ESM, NodeNext), `pg` for Postgres
- `apps/api/migrations/NNN_name.sql`: schema migrations, applied in order by `apps/api/src/migrate.ts` (on API start and via `pnpm db:migrate`). Never edit an applied migration (the runner checks checksums); add a new file.
- `docker-compose.yml`: `db` (pgvector/pgvector:pg16, bound to 127.0.0.1), `api`, `web`

## Database rules

- Every user-owned table has `user_id`, and child tables reference their parent with a composite FK `(parent_id, user_id)`, so ownership cannot drift. Every query on user data filters by `user_id`.
- Retrieval reads from the `active_chunks` view, never `chunks` directly, so inactive versions are never searched. The view's `c.*` column list is fixed when it is created: a migration that adds a column to `chunks` must also recreate the view.
- Activate a version only with `SELECT activate_document_version(version_id, user_id)`: it is atomic and keeps the old version active unless the new one is `ready`. Only the indexing job calls it, in the same transaction that stores the version's chunks and sets `ready`, so a version is never active without its chunks and the previous version stays searchable until then.
- Version lifecycle: upload stores the PDF (`processing`), parses it in the request (pages and tables stored, `page_count` set, still `processing`; or `failed` with no pages), then `src/modules/indexing/` chunks and embeds it in the background and sets `ready` + active, or `failed` with an `error`. A `failed` version may keep its parsed pages and tables (for a retry) but never has chunks and is never active.
- Chunks (`chunks`): one physical page each (`page_start = page_end`), `source` `text` or `table` (`table_index` set for table chunks, whose text is labelled and marks the summary as generated), numbered in page order. Inserted only by `saveChunksAndActivate`, which first re-checks under `FOR UPDATE` that the version is the user's and still `processing`, so duplicate or retried jobs never store twice.
- Lock order: a transaction that locks both a document and one of its versions locks the document first (as `DELETE FROM documents` and `activate_document_version` do), or it can deadlock with a delete.
- Startup recovery (`resumePendingIndexing`, awaited in `src/index.ts` before `app.listen`) holds the only two queries across users: `failOrphanedVersions` marks every `processing` version with no `page_count` (a crash before parsing was saved) `failed`, so the user uploads again; `listPendingVersions` returns `(version_id, user_id)` pairs of parsed versions to requeue, and every later step filters by that `user_id`.
- Run one API process per database: the indexing queue is in-process and startup recovery assumes no other process is parsing an upload. Local caveat: Docker publishes no API port, so `pnpm dev` can run beside the Docker `api` against the same database; starting one (or a `tsx watch` reload) then fails an upload the other is still parsing. Stop one first.
- Extracted text lives in `document_pages` (one row per physical page, 1-based, empty pages kept as `''`), written in the same transaction as its tables and `page_count`. A version that fails parsing has an `error` message and no pages.
- Tables found in a PDF live in `document_tables` (per version and physical page: `headers` JSON array, `data_rows` JSON array of rows aligned to them, generated `summary`), written by `saveVersionTables` inside the same transaction as the pages. Regions that look tabular but do not fit one column grid are not stored: a note goes into `document_versions.table_warnings` and their text stays in the page text. Table detection never fails a version; a storage error rolls back pages and tables together and the version is marked `failed`.
- Deleting a user, document or version cascades to everything under it. Message `citations` are JSON snapshots, so chat history survives document deletion.

## Auth rules

- Backend features live in `apps/api/src/modules/<feature>/` as `<feature>.routes.ts` (HTTP), `.service.ts` (logic), `.repository.ts` (SQL). No base classes or DI.
- Every user-data route uses `requireAuth` (`src/middleware/require-auth.ts`) and filters by `req.user.id`. It verifies the JWT only; `GET /auth/me` also checks the user still exists.
- Session: HS256 JWT from `jose` in the httpOnly, SameSite=Lax `session` cookie. `Secure` only when `COOKIE_SECURE=true`.
- The browser only calls same-origin `/api/*`, which `next.config.ts` rewrites to `API_URL`. Docker publishes no API port. No CORS, no CSRF tokens.
- That rewrite passes the client's `X-Forwarded-For` through unchanged and adds no client IP, so `trust proxy` stays off and rate limits are keyed by email, not IP.
- Throw `HttpError(status, message)` for client-facing errors. `errorHandler` (`src/errors.ts`) maps Zod errors to 400 and hides everything else behind a 500.
- Frontend: `proxy.ts` only checks the cookie exists; `app/(protected)/layout.tsx` verifies it with `/auth/me`. Put pages that need a user under `app/(protected)/`.

## Commands (run from repo root)

| Task                                                             | Command                                           |
| ---------------------------------------------------------------- | ------------------------------------------------- |
| Install                                                          | `pnpm install`                                    |
| DB only                                                          | `pnpm db:up` / `pnpm db:down`                     |
| Dev (web + api, hot reload)                                      | `pnpm dev` (needs the DB up and `.env`)           |
| Build / lint / typecheck                                         | `pnpm build` / `pnpm lint` / `pnpm typecheck`     |
| Migrate the dev DB                                               | `pnpm db:migrate`                                 |
| Integration tests (real Postgres, separate `<db>_test` database) | `pnpm test` (needs the DB up)                     |
| Full stack in Docker, hot reload (merges the override file)      | `docker compose up`                               |
| Full stack in Docker, production builds                          | `docker compose -f docker-compose.yml up --build` |

Ports: web 3000, API 4000 (`GET /health` also checks the DB; not published in Docker), Postgres 5432 (`POSTGRES_PORT`).

Docker dev (`docker-compose.override.yml`): each container mounts only the root pnpm files (read-only) and its own `apps/<app>`; `node_modules` and `.next` live in named volumes, never in the Windows checkout. File watching polls (`CHOKIDAR_USEPOLLING`, `NEXT_WATCH_POLL_MS`) because Docker Desktop does not pass Windows file events into containers. A new dependency reinstalls on the next `docker compose up` (the lockfile changed); no rebuild needed. Never run `docker compose down -v` unless the user asks: it deletes the database.

## Rules

- No LangChain, LlamaIndex or prebuilt RAG templates. Write chunking, embedding, retrieval and prompting ourselves.
- Logs never contain document text, API keys or third-party response bodies: log ids and error codes (`EmbeddingError.code`, pg SQLSTATE), not `err` or `err.message`.
- Tests never call Gemini: `setup-env.ts` removes `GEMINI_API_KEY`, and integration tests `vi.mock` `embeddings.js` with `fakeEmbed` (`src/test/fake-embeddings.ts`). Uploads start background jobs: `await waitForIndexing()` before asserting on indexed state, truncating, or closing the pool.
- No secrets in source control. Config comes from env vars, and `.env.example` documents each one. `.env` is git-ignored.
- Strict TypeScript everywhere (`tsconfig.base.json`). No `any` without a reason.
- Keep it simple: no extra layers, packages or abstractions until a feature needs them.
- TypeScript is pinned to `~6.0` because typescript-eslint and eslint-config-next do not support TS 7 yet. ESLint is on 9 because the Next.js plugins do not support ESLint 10 yet.
- The API loads `../../.env` with Node's `--env-file-if-exists`, so no dotenv.
- Run `pnpm lint && pnpm typecheck && pnpm test && pnpm build` before calling work done.

## Status

- Phase 1 (scaffold): done.
- Task 1 (database schema, migrations, integration tests): done.
- Issue #1 (authentication): done.
- Issue #3 (PDF upload and document library): done. `POST /documents` takes the raw PDF body (`Content-Type: application/pdf`, URI-encoded name in `X-Filename`, max 20 MB, `%PDF-` signature checked) and stores it as version 1 with status `processing`; `GET /documents` lists metadata only. `next.config.ts` raises `experimental.proxyClientMaxBodySize` to 21 MB, because Next cuts proxied bodies at 10 MB.
- Issue #4 (page-aware PDF parsing): done. Upload parses the PDF in the request with `pdfjs-dist` (`src/modules/documents/pdf-text.ts`), then stores pages and sets `ready`, or sets `failed` with a user-safe `error` (damaged, password-protected, no extractable text). Test PDFs are built by `src/test/pdf-fixture.ts`.
- Issue #5 (tables): `extractPdfPages` also runs `detectTables` (`src/modules/documents/pdf-tables.ts`) on each page's pdf.js text items, so the PDF is parsed once. Test PDFs with positioned text (tables) are built by `src/test/table-pdf-fixture.ts`.
- Issue #6 (chunking and embeddings): `src/modules/indexing/` — `chunking.ts` (cl100k_base token counts via `gpt-tokenizer`, ≤ 500 tokens, ~50 overlap, splits at paragraph/line/sentence/word, never across pages; tables as labelled row chunks), `embeddings.ts` (`fetch` to Gemini `gemini-embedding-001` through its OpenAI-compatible endpoint, `dimensions: 1536`; the item at index 0 comes back without an `index`; vectors are not normalized, which cosine distance ignores; batches of ≤ 100 inputs / 100k tokens, 30 s timeout, 4 attempts with backoff on 429/5xx/network), `indexing.service.ts` (in-process queue, 2 jobs at a time, resumed on API start; unparsed leftovers are failed then). Migration 005 adds `chunks.source` and `chunks.table_index` and recreates `active_chunks`. `GEMINI_API_KEY` is optional at startup. The library polls while a document is `processing`.
- Issue #7 (retrieval): `src/modules/retrieval/` — `searchChunks` fuses vector and full-text matches by rank over the oldest active copy of each file, `mergeByPage` groups them into pages, `POST /search` returns 8. If query embedding fails (one 5 s try) it is keyword only and `degraded`. A page's text and table chunks are both kept, so values can repeat.
- Issue #8 (chat): done. `src/modules/chat/` — `POST /chat`, one question, no saved history, no streaming. Pages that no word matched and are over `MAX_DISTANCE` are dropped (if all are, `isIdentityQuestion` — a `name`/`author`/`who`/`whose` question made only of listed words — still asks about the closest page); `gemini-chat.ts` asks `gemini-3.8-flash` for JSON (90 s in all; one retry, only on HTTP 503); `checkReply` requires every `[n]` to have a quote found on that page, else `no_evidence`. `next.config.ts` sets `experimental.proxyTimeout` to 105 s (the default 30 s cuts answers); the Docker web dev server must be restarted to apply a config change. Seen on 2026-12-12: answers took 20–50 s, one call passed 90 s, and Gemini returned several 503s.
- Document deletion: done. `DELETE /documents/:id` is one owner-filtered statement; the cascades do the rest, and it answers the same 404 for unknown, malformed and other users' ids. `saveVersionPages` locks the document first, or it deadlocks with a delete. Chat citations are snapshots and stay.
