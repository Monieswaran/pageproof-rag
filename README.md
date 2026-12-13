# ViralLens RAG — Chat With Your Documents

A full-stack retrieval-augmented generation (RAG) app: upload documents, then ask questions answered from their content. Built as a take-home assignment for ViralLens.

> **Status:** the project scaffold, database schema, authentication, PDF upload, page-by-page text extraction, table detection, chunking, Gemini embeddings, hybrid retrieval, cited chat answers and document deletion are complete.

## Tech stack

| Layer    | Technology                                                     |
| -------- | -------------------------------------------------------------- |
| Frontend | Next.js 16 (App Router), React 19, Tailwind CSS v4, TypeScript |
| Backend  | Express 5, Node.js, TypeScript (ESM)                           |
| Database | PostgreSQL 16 with the `pgvector` extension                    |
| Tooling  | pnpm workspaces, ESLint, strict TypeScript, Docker Compose     |

No LangChain or prebuilt RAG templates: the RAG pipeline is written by hand. How AI tools were used to build it, and where they were wrong: [docs/AI_SETUP.md](docs/AI_SETUP.md).

## Architecture

```
virallens-rag/
├── apps/
│   ├── web/          Next.js frontend (port 3000)
│   └── api/          Express API (port 4000), talks to Postgres via `pg`
│       └── migrations/   SQL migrations (pgvector, core schema), applied on API start
├── docker-compose.yml   db + api + web
└── tsconfig.base.json   Shared strict TypeScript settings
```

```
Browser ──► web (Next.js :3000) ──/api/*──► api (Express :4000) ──► Postgres + pgvector (:5432)
```

The browser only talks to the web app: `/api/*` is forwarded to the API on the server side, so the session cookie stays same-origin (no CORS). In Docker the API has no published port.

| Endpoint                | What it does                                                                                                                                                                                                                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`           | `{"status":"ok","db":"ok"}` when the API can reach the database (503 otherwise)                                                                                                                                                                                                         |
| `POST /auth/signup`     | `{ email, password }` (8–72 bytes): creates the user and starts a session (201)                                                                                                                                                                                                         |
| `POST /auth/login`      | `{ email, password }`: starts a session; 401 "Invalid email or password"                                                                                                                                                                                                                |
| `POST /auth/logout`     | Clears the session cookie (204)                                                                                                                                                                                                                                                         |
| `GET /auth/me`          | The signed-in user, or 401                                                                                                                                                                                                                                                              |
| `POST /documents`       | Raw PDF body (`Content-Type: application/pdf`, URI-encoded name in `X-Filename`), max 20 MB: stores it in Postgres and extracts each page's text (201, `status` `processing`, or `failed` if unreadable); chunking and embedding then run in the background and set `ready` or `failed` |
| `GET /documents`        | The signed-in user's documents: name, size, upload date, status, page count, failure reason. Never the file bytes                                                                                                                                                                       |
| `DELETE /documents/:id` | Permanently deletes your document with its file, pages, tables, chunks and embeddings (204). 404 for an unknown id or another user's document                                                                                                                                           |
| `POST /search`          | `{ query }` (1–1000 characters): the 8 best pages from hybrid vector and keyword search over your active documents; `degraded: true` when only keywords could be used                                                                                                                   |
| `POST /chat`            | `{ question }`: one answer with citations (file name, page, quote), or `no_evidence`. 20 questions per 15 minutes per user; 502/503/504 when Gemini fails                                                                                                                               |

Sessions are a signed JWT in an httpOnly, SameSite=Lax cookie. Failed logins are rate-limited per email. The `/documents` routes need a session and only ever see the caller's own documents; uploads are checked for the `.pdf` extension, the PDF MIME type and the `%PDF-` file signature.

## Asking questions

Upload a PDF on **Documents**, wait for **Processed**, then ask on **Chat**. Each question stands alone; no history is saved.

1. Hybrid search picks up to 8 pages. A page is used if a word matched it or it is close enough in meaning; with none, Gemini is not asked. The exception: a plain question about who the document is about or by ("What is my name?", "Who is the candidate?") is then asked about the closest page alone, because such questions rarely resemble the text that answers them. Only a fixed list of words counts, so "What is the name of the capital of France?" is still refused without asking.
2. `gemini-3.8-flash` answers from those pages only, with a quote for every `[n]`.
3. The API checks that each quote is on the page it cites, and takes the file name and page number from the database. An answer with any unsupported marker is not shown.

Limits to know about:

- A matching quote shows the text is on that page, not that it supports the claim.
- Document text is treated as untrusted and the model has no tools, but a hostile document could still skew the wording of an answer.
- Answers take seconds to about a minute (see Biggest risks) and can take over 90 seconds, which fails with a timeout. Gemini also returns temporary 503 errors: the API retries once within the same 90 seconds, then **Try again** is offered.
- With Docker, restart the web container after editing `next.config.ts` (`docker compose restart web`): the running dev server does not pick it up.

### Manual check

With a PDF whose contents you know: ask about a fact on a known page (the citation names that page and the quote is on it); ask about a table value; ask something the document does not cover (refused); ask before uploading anything (refused); and confirm that instructions written inside the document are not obeyed.

## Prerequisites

- Node.js 26 or later
- pnpm 12: `npm i -g pnpm@12.28.0`
- Docker Desktop (running)

## Local development setup

```powershell
# Windows PowerShell (on macOS/Linux use: cp .env.example .env)
Copy-Item .env.example .env   # set POSTGRES_PASSWORD (also in DATABASE_URL), JWT_SECRET and GEMINI_API_KEY
pnpm install
pnpm db:up                    # start Postgres + pgvector in Docker
pnpm db:migrate               # create the schema (the API also does this on start)
pnpm dev                      # web on http://localhost:3000, API on http://localhost:4000
```

If port 5432 is already in use, change `POSTGRES_PORT` in `.env` and the port in `DATABASE_URL` to match.

Other scripts (run from the repo root):

| Command           | What it does                                                                         |
| ----------------- | ------------------------------------------------------------------------------------ |
| `pnpm build`      | Build both apps                                                                      |
| `pnpm lint`       | ESLint both apps                                                                     |
| `pnpm typecheck`  | `tsc --noEmit` in both apps                                                          |
| `pnpm test`       | Database integration tests against a separate `<db>_test` database (needs the DB up) |
| `pnpm db:migrate` | Apply pending SQL migrations                                                         |
| `pnpm db:down`    | Stop the Docker services                                                             |

## Docker setup

Run the whole stack (database, API and web) in containers, with hot reload:

```powershell
Copy-Item .env.example .env   # if not done already
docker compose up             # add -d to run in the background
```

- Web: http://localhost:3000
- API health, through the web proxy: http://localhost:3000/api/health

`docker compose up` merges `docker-compose.override.yml`, which runs the API with `tsx watch` and the web app with `next dev` from your source files. Saved changes restart the API or refresh the browser within a few seconds, with no rebuild. Dependencies are installed inside the containers, into Docker volumes, the first time and whenever `pnpm-lock.yaml` changes; the first start takes a minute or two.

Stop with `docker compose down`. Your database is kept. `docker compose down -v` deletes it, along with the containers' installed packages. Don't run this and `pnpm dev` at the same time, since both use port 3000.

Production builds ignore the override file:

```powershell
docker compose -f docker-compose.yml up --build
```

## Decisions and trade-offs

| Decision                                                                   | Why                                                                    | What it costs                                                                                                |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| PDFs stored as `bytea` in Postgres                                         | No disk state: deleting a document is one cascading delete             | Each file (up to 20 MB) is stored in the database, with its text and embeddings                              |
| `pgvector` in the same Postgres                                            | One place to filter by `user_id` and to delete                         | The vector index filters by user after its scan, so a very large shared index would need another search plan |
| Vector and full-text search, fused by rank                                 | Vector search alone is weak on exact values, such as numbers in tables | Two searches per question; keyword matching is English only                                                  |
| Chunks never cross a page (up to 500 tokens, about 50 overlap)             | Every citation has an exact page number                                | Text split across two pages is never in one chunk                                                            |
| Refuse below a relevance cutoff, and check every quote                     | A wrong answer is worse than no answer                                 | Some answerable questions are refused; an answer with any unsupported marker is dropped whole                |
| Document text is untrusted data in the prompt                              | An uploaded PDF can carry instructions (prompt injection)              | Reduces the risk, does not remove it                                                                         |
| Gemini free tier instead of OpenAI, through its OpenAI-compatible endpoint | A demo at no cost                                                      | Rate limits, variable latency, and data-use terms unfit for private documents (see Risks)                    |
| Same-origin `/api` proxy and an httpOnly, SameSite=Lax JWT cookie          | Needs no CORS setup and no CSRF tokens                                 | The API is only meant to be reached through the web app                                                      |
| Indexing queue inside the API process                                      | No queue service to run; parsed uploads are picked up again on restart | One API process per database                                                                                 |

**Identity-question fallback.** "What is my name?" about a résumé was refused: the page holding the name shares no word with the question and is far from it in meaning. So when no page passes the cutoff, a plain identity question is asked about the closest page alone. It must contain `name`, `author`, `who` or `whose` (or a plural) and otherwise only words from a short fixed list. The cutoff and the quote check are unchanged.

## Not built, and why

| Not built                             | Why                                                                                                                                    |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| New versions of a document            | The schema supports them (`activate_document_version`, the `active_chunks` view), but no re-upload endpoint or UI was wired up in time |
| Streaming answers                     | An answer is shown only after all its citations are checked, so it has to be complete first                                            |
| Chat history                          | Kept to single question and answer to limit scope; the `chats` and `messages` tables are unused                                        |
| OCR for scanned PDFs                  | Only the PDF text layer is read; OCR is a separate pipeline. A scan is marked failed with a reason                                     |
| DOCX and XLSX                         | Scope was PDF only, and citations rely on its physical pages                                                                           |
| Sharing documents                     | Every query is scoped to one owner; sharing would need a permission model                                                              |
| Password reset and email verification | Both need an email service, which the app does not have                                                                                |
| Cloud deployment                      | One Docker command runs the whole stack (see Docker setup)                                                                             |

## Biggest risks

- **Data use.** If the API key's Google Cloud project has no active billing (the unpaid tier), Google uses submitted content and responses to improve its products and machine learning, and human reviewers may read them after they are disconnected from the account ([terms](https://ai.google.dev/gemini-api/terms)). The unpaid tier may not be used to serve users in the EEA, Switzerland or the UK. Indexing sends every chunk of an uploaded file, and each question that reaches the model sends its retrieved pages. Do not upload private documents on the unpaid tier; production needs the paid tier, where content is not used to improve products and is logged for a limited time to detect misuse.
- **Latency and rate limits.** In requests traced during development, answer generation was about 94–99% of the time and took roughly 4 to 62 seconds; a call can pass the 90 second timeout. Quick successive questions can hit Gemini's rate limit (429), which answer generation does not retry.
- **Citations are checked for existence, not meaning.** A quote must be on the cited page, but not every claim has to follow from it.
- **Prompt injection.** The model has no tools and its answer is shown as plain text, but a hostile document could still skew the wording.
- **Resource abuse.** There are no per-user upload quotas and no page or time limit on PDF parsing, which runs in the API process. `POST /search` has no rate limit.
- **Identity fallback.** English only; with many documents the closest page may come from the wrong file.
- **Sessions cannot be revoked.** Logout clears the cookie, but a copied token stays valid until it expires (1 hour by default).

## Implementation status

- [x] pnpm monorepo, strict TypeScript, ESLint
- [x] Next.js landing page with Tailwind
- [x] Express API with a database-backed health check
- [x] PostgreSQL 16 + pgvector via Docker Compose
- [x] Database schema with migrations, per-user ownership, document versions (schema only), cascading deletes and integration tests
- [x] User authentication (email and password, JWT session cookie, protected pages, integration tests)
- [x] PDF upload (stored as `bytea` in Postgres) and document library
- [x] Page-aware PDF text extraction (`pdfjs-dist`, one `document_pages` row per page)
- [x] Table detection, stored per page with a generated summary
- [x] Token-aware chunking (per page, tables as labelled chunks) and Gemini `gemini-embedding-001` embeddings (1536 dimensions) stored with pgvector
- [x] Hybrid retrieval (vector and full-text, fused by rank), merged by page
- [x] Chat with cited answers, with a narrow fallback for identity questions
- [x] Permanent document deletion
