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

No LangChain or prebuilt RAG templates: the RAG pipeline is written by hand.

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
- Answers often take 20–50 seconds and can take over 90, which fails with a timeout. Gemini also returns temporary 503 errors: the API retries once within the same 90 seconds, then **Try again** is offered.
- With Docker, restart the web container after editing `next.config.ts` (`docker compose restart web`): the running dev server does not pick it up.

### Manual check

With a PDF whose contents you know: ask about a fact on a known page (the citation names that page and the quote is on it); ask about a table value; ask something the document does not cover (refused); ask before uploading anything (refused); and confirm that instructions written inside the document are not obeyed.

## Prerequisites

- Node.js 22 or later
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

## Implementation status

- [x] pnpm monorepo, strict TypeScript, ESLint
- [x] Next.js landing page with Tailwind
- [x] Express API with a database-backed health check
- [x] PostgreSQL 16 + pgvector via Docker Compose
- [x] Database schema with migrations, per-user ownership, document versions, cascading deletes and integration tests
- [x] User authentication (email and password, JWT session cookie, protected pages, integration tests)
- [x] PDF upload (stored as `bytea` in Postgres) and document library
- [x] Page-aware PDF text extraction (`pdfjs-dist`, one `document_pages` row per page)
- [x] Token-aware chunking (per page, tables as labelled chunks) and Gemini `gemini-embedding-001` embeddings (1536 dimensions) stored with pgvector
- [x] Hybrid retrieval (vector and full-text, fused by rank), merged by page
- [x] Chat with cited answers
- [x] Permanent document deletion
