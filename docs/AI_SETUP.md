# AI setup

Items marked † are the author's account and are not recorded in the repository. Unmarked points come from the code, the Git history or the development session logs; the logs are not in the repository.

## Tools

- **Claude Code** did most of the implementation and testing: every non-merge commit on `main` carries its co-author line. Its rulebook is [CLAUDE.md](../CLAUDE.md): database, auth and logging rules, commands, and a status note per task.
- **ChatGPT** for planning and for reviewing plans and reports.†
- **CodeRabbit** for pull request review.†

## Project skills (`.claude/skills/`)

Vendored in commit `c227abd`, so every session works from the same guidance.

| Skill                              | What it covers                                                                                                                 |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `frontend-design`                  | Visual design direction for the web UI                                                                                         |
| `shadcn`                           | shadcn/ui component and styling rules. Reviewed after a Socket security alert.† The app uses its own components, not shadcn/ui |
| `supabase-postgres-best-practices` | Schema, indexing, `pgvector` and query guidance                                                                                |
| `vercel-react-best-practices`      | React and Next.js performance rules                                                                                            |

`webapp-testing` works through Python Playwright scripts (see the version pinned in `skills-lock.json`), and was dropped because this stack is TypeScript only.† `skills-lock.json` still lists it, along with `backend-dev-guidelines` and `web-design-guidelines`, which are not vendored either.

## Workflow

1. Features are worked from numbered GitHub issues.†
2. The plan is reviewed before any code, and larger features are built in stages with a review after each.†
3. One branch and pull request per feature, merged by a person (pull requests #14 to #28). The exceptions went straight to `main`: the initial scaffold and skills, and the chunking and embedding work.
4. `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` before merging. These are run locally: the repo has no CI.

## Where the AI was wrong

### The main one: a fix that opened a hole

**The bug.** "What is the name?" about a résumé was refused. Tracing the request showed why: the page with the name had a cosine distance of about 0.577, over the 0.50 cutoff, and shared no keyword with the question, so Gemini was never asked.

**The wrong fix.** The AI's first fallback sent the closest page to the model whenever the question contained `name`, `author`, `who` or `whose`. Its tests passed, including one showing that "What is the capital of France?" was still refused. That question contains none of the trigger words. This version was never committed.†

**How it was caught.** A deliberate control run against real Gemini asked "What is the **name** of the capital of France?". It got through the filter and reached the model. The model refused, but only the model stood in the way. The author then required that unrelated questions not be sent at all.†

**The fix.** Every word of the question must now be an identity word or on a short list of filler words ("my", "candidate", "resume" and so on). "Capital" and "France" are on neither, so the question is refused without a model call. Tests cover it (commit `9f44b7b`).

**The lesson.** A negative test has to try to trip the rule it guards.

### Others

- **"The repo uses Nx."†** It does not: there is no `nx.json`, now or in the history, and no `nx` dependency.
- **"Chunking is committed on `feature/chunking-embeddings`", taken to mean it was on GitHub.†** GitHub had no such branch; checking the remote showed it. The three commits were later pushed straight to `main`, without a pull request.
- **Delete during upload deadlocked.** Saving parsed pages locked the version before its document, against the lock order written in CLAUDE.md. A test that runs the two transactions against each other reproduced the deadlock; the save now locks the document first (commit `0ebf15b`).
