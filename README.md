# PageProof — Chat With Your Documents

PageProof is a RAG app for chatting with your PDFs, built in ~4 days: upload documents, then ask questions answered from their content.

**Why PageProof:** every answer must prove itself with a verified quote from a real page, or the app refuses.

> **Status:** the project scaffold, database schema, authentication, PDF upload, page-by-page text extraction, table detection, chunking, Gemini embeddings, hybrid retrieval, cited chat answers and document deletion are complete.

To run it, see [Run with Docker](#run-with-docker).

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
pageproof-rag/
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

## Run with Docker

This runs the whole app from a fresh clone. Node.js and pnpm are **not** needed on your machine.

### You need

- Git, and access to this GitHub repository. It is **private**: ask the owner for access before you try to clone it
- Docker Desktop (or Docker Engine with Compose), running
- A Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey). On the unpaid tier, do not upload private documents (see [Biggest risks](#biggest-risks))

### 1. Get the code and create `.env`

Windows PowerShell:

```powershell
git clone https://github.com/Monieswaran/pageproof-rag.git
cd pageproof-rag
Copy-Item .env.example .env
```

macOS or Linux:

```sh
git clone https://github.com/Monieswaran/pageproof-rag.git
cd pageproof-rag
cp .env.example .env
```

### 2. Fill in `.env`

| Variable            | Value                                                                    |
| ------------------- | ------------------------------------------------------------------------ |
| `POSTGRES_PASSWORD` | A generated secret. Required: Compose will not start without it          |
| `JWT_SECRET`        | Another generated secret, at least 32 characters. Required               |
| `GEMINI_API_KEY`    | Your key. The app starts without it, but cannot index or answer anything |

Run this twice and use a different result for each secret. It works in PowerShell, macOS and Linux:

```sh
docker run --rm node:26.15-alpine node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

The output is letters and digits only, which matters because the password is placed in a database URL. Leave the other settings at their defaults; Docker does not use `DATABASE_URL`. Never commit `.env`.

### 3. Start

```sh
docker compose -f docker-compose.yml up --build
```

The first run downloads images and packages, then builds, so it takes a while. Keep the terminal open, or add `-d` to run in the background. The `-f` option selects the production build; without it you get the development setup described below.

### 4. Check that it works

1. Open http://localhost:3000/api/health. Expect `{"status":"ok","db":"ok"}`.
2. Open http://localhost:3000 and sign up with any email address and a password of at least 8 characters (at most 72 bytes). Then log out and log in again with the same details.
3. On **Documents**, upload a PDF that has selectable text (scans are not supported), up to 20 MB.
4. Wait for the status to change from **Processing** to **Processed**.
5. On **Chat**, ask about something you know is in the PDF. Expect an answer that cites the file name, page and a quote. It can take a minute.
6. Ask about something the PDF does not cover. Expect "I could not find an answer to that in your documents."

To stop: press Ctrl+C in the terminal where Compose is running in the foreground. If you started it with `-d`, or want to stop it from another terminal, run `docker compose -f docker-compose.yml stop` in the project folder. Your data is kept either way.

### Ports

| Port | Used by                            | If it is taken                             |
| ---- | ---------------------------------- | ------------------------------------------ |
| 3000 | Web app, reachable on your network | Free it; there is no setting for this port |
| 5432 | Postgres, on `127.0.0.1` only      | Set `POSTGRES_PORT` in `.env`              |

The API is not published: it is reached through the web app at `/api`.

### Common problems

| Problem                                                 | What to do                                                                                                                                                           |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `set POSTGRES_PASSWORD in .env` (or `JWT_SECRET`)       | Fill in that variable                                                                                                                                                |
| The API container exits right after starting            | If `docker compose -f docker-compose.yml logs api` says `JWT_SECRET must be set and at least 32 characters`, use a generated secret and run step 3 again             |
| Upload shows **Failed**: embedding is not configured    | Set `GEMINI_API_KEY`, run step 3 again, delete the failed document and upload it again                                                                               |
| "quota or rate limit was exceeded"                      | Wait a minute and retry. If it keeps happening, the key's quota is used up                                                                                           |
| The API cannot log in to Postgres after a password edit | The database keeps the password it was created with. Put the original password back in `.env` and run step 3 again. See the warning below before considering a reset |
| The API container exited for another reason             | See `docker compose -f docker-compose.yml logs api`. If the database was still starting, run step 3 again                                                            |
| You have another clone of this repository               | All clones share one project name, so also the containers and database. Add `-p some-other-name` to every `docker compose` command to keep them apart                |

**Gemini free-tier limit.** During testing, Gemini's free tier for the configured answer model (`gemini-3.8-flash`) allowed 20 answer-generation requests per day per Google Cloud project. Once the quota is exhausted, chat requests may fail with "The answer service quota or rate limit was exceeded" (Gemini returns 429) until the quota resets. Limits may vary by model, account and provider policy.

> **Warning: destructive reset.** `docker compose -f docker-compose.yml down -v` permanently deletes the database, including every account and uploaded document. It does not fix a mistyped password without losing that data. Use it only if you no longer need any of it.

The build prints an npm `install-scripts` warning about pnpm; it is harmless.

## Development

### Local development (Node.js on your machine)

Also needs Node.js 26 or later and pnpm 12 (`npm i -g pnpm@12.28.0`). Docker Desktop still runs the database. Fill in `.env` as above, and put the same password in `DATABASE_URL`.

```powershell
# Windows PowerShell (on macOS/Linux use: cp .env.example .env)
Copy-Item .env.example .env   # if not done already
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

### Development with Docker (hot reload)

```sh
docker compose up
```

`docker compose up` merges `docker-compose.override.yml`, which runs the API with `tsx watch` and the web app with `next dev` from your source files. Saved changes restart the API or refresh the browser within a few seconds, with no rebuild. Dependencies are installed inside the containers, into Docker volumes, the first time and whenever `pnpm-lock.yaml` changes; the first start takes a minute or two.

Stop with `docker compose down`. Your database is kept. `docker compose down -v` deletes it, along with the containers' installed packages. Don't run this and `pnpm dev` at the same time, since both use port 3000.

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
| Cloud deployment                      | One Docker command runs the whole stack (see Run with Docker)                                                                          |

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
