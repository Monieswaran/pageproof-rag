import {
  listVersionTables,
  markVersionFailed,
} from '../documents/documents.repository.js';
import { buildChunks, type Chunk } from './chunking.js';
import { EmbeddingError, embedTexts } from './embeddings.js';
import {
  failOrphanedVersions,
  findIndexableVersion,
  listPendingVersions,
  listVersionPages,
  saveChunksAndActivate,
} from './indexing.repository.js';

const MAX_CONCURRENT_JOBS = 2;

/** Queued or running jobs, by version id: one job per version at a time. */
const jobs = new Map<string, string>();
const queue: string[] = [];
let running = 0;

/**
 * Indexes a parsed version in the background: chunk, embed, then store the
 * chunks, set 'ready' and activate in one transaction. Never throws.
 */
// shortcut: an in-process queue, lost on restart (resumePendingIndexing picks
// the versions up again on start); move to a job table once there are several API instances.
export function enqueueIndexing(userId: string, versionId: string): void {
  if (jobs.has(versionId)) return;
  jobs.set(versionId, userId);
  queue.push(versionId);
  pump();
}

function pump() {
  while (running < MAX_CONCURRENT_JOBS) {
    const versionId = queue.shift();
    if (versionId === undefined) return;
    const userId = jobs.get(versionId) ?? '';
    running++;
    void indexVersion(userId, versionId)
      .catch(() => undefined) // indexVersion handles its own errors; never crash the process
      .finally(() => {
        running--;
        jobs.delete(versionId);
        pump();
      });
  }
}

/** Resolves once no job is queued or running (tests, graceful shutdown). */
export async function waitForIndexing(): Promise<void> {
  while (jobs.size > 0) await new Promise((r) => setTimeout(r, 10));
}

/**
 * On start: fail versions a previous process never finished parsing, then
 * requeue the ones it parsed but never indexed. Call before app.listen.
 */
export async function resumePendingIndexing(): Promise<number> {
  await failOrphanedVersions();
  const pending = await listPendingVersions();
  for (const { userId, versionId } of pending)
    enqueueIndexing(userId, versionId);
  return pending.length;
}

export async function indexVersion(
  userId: string,
  versionId: string,
): Promise<void> {
  try {
    if (!(await findIndexableVersion(userId, versionId))) return;
    const [pages, tables] = await Promise.all([
      listVersionPages(userId, versionId),
      listVersionTables(userId, versionId),
    ]);
    // Chunking a 2,000-page PDF takes seconds of CPU: one page at a time,
    // yielding in between, so other requests are not starved meanwhile.
    const chunks: Chunk[] = [];
    for (const page of pages) {
      await new Promise((resolve) => setImmediate(resolve));
      const pageTables = tables.filter((t) => t.pageNumber === page.pageNumber);
      for (const chunk of buildChunks([page], pageTables))
        chunks.push({ ...chunk, chunkIndex: chunks.length });
    }
    if (chunks.length === 0)
      throw new EmbeddingError('The document has no text to index', 'empty');

    const vectors = await embedTexts(chunks.map((c) => c.content));
    // false: deleted, or finished by another run meanwhile; nothing to record
    await saveChunksAndActivate(userId, versionId, chunks, vectors);
  } catch (err) {
    // Log codes only: messages from pg or fetch can quote document text or headers
    console.error(
      `Indexing failed for version ${versionId}: ${errorCode(err)}`,
    );
    const reason =
      err instanceof EmbeddingError ? `: ${lowerFirst(err.message)}` : '';
    await markVersionFailed(
      userId,
      versionId,
      `The document could not be indexed${reason}`,
    ).catch(() =>
      console.error(`Could not mark version ${versionId} as failed`),
    );
  }
}

function errorCode(err: unknown): string {
  if (err instanceof EmbeddingError) return err.code;
  if (err && typeof err === 'object' && 'code' in err)
    return `db_${String(err.code)}`;
  return 'unexpected';
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
