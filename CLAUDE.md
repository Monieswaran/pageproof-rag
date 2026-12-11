# ViralLens — Chat With Your Documents (RAG)

Take-home assignment. A pnpm monorepo:

- `apps/web`: Next.js 16 (App Router), React 19, Tailwind CSS v4, TypeScript
- `apps/api`: Express 5, Node.js, TypeScript (ESM, NodeNext), `pg` for Postgres
- `db/init.sql`: runs once when the Postgres volume is created (enables `pgvector`)
- `docker-compose.yml`: `db` (pgvector/pgvector:pg16), `api`, `web`

## Commands (run from repo root)

| Task                        | Command                                       |
| --------------------------- | --------------------------------------------- |
| Install                     | `pnpm install`                                |
| DB only                     | `pnpm db:up` / `pnpm db:down`                 |
| Dev (web + api, hot reload) | `pnpm dev` (needs the DB up and `.env`)       |
| Build / lint / typecheck    | `pnpm build` / `pnpm lint` / `pnpm typecheck` |
| Full stack in Docker        | `docker compose up --build`                   |

Ports: web 3000, API 4000 (`GET /health` also checks the DB), Postgres 5432 (`POSTGRES_PORT`).

## Rules

- No LangChain, LlamaIndex or prebuilt RAG templates. Write chunking, embedding, retrieval and prompting ourselves.
- No secrets in source control. Config comes from env vars, and `.env.example` documents each one. `.env` is git-ignored.
- Strict TypeScript everywhere (`tsconfig.base.json`). No `any` without a reason.
- Keep it simple: no extra layers, packages or abstractions until a feature needs them.
- TypeScript is pinned to `~6.0` because typescript-eslint and eslint-config-next do not support TS 7 yet. ESLint is on 9 because the Next.js plugins do not support ESLint 10 yet.
- The API loads `../../.env` with Node's `--env-file-if-exists`, so no dotenv.
- Run `pnpm lint && pnpm typecheck && pnpm build` before calling work done.

## Status

- Phase 1 (scaffold): done.
- Later phases (auth, document ingestion, embeddings and retrieval, chat): not started.
