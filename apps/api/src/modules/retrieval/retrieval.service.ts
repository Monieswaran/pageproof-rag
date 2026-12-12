import { CHUNK_OVERLAP_TOKENS, countTokens } from '../indexing/chunking.js';
import type { ChunkHit } from './retrieval.repository.js';

/** One page of one document, with what a citation needs. */
export type PageHit = Pick<
  ChunkHit,
  | 'documentId'
  | 'versionId'
  | 'versionNumber'
  | 'title'
  | 'filename'
  | 'sha256'
  | 'pageNumber'
  | 'score'
> & {
  content: string;
  /** The matched chunks, in page order. */
  chunks: Pick<
    ChunkHit,
    'chunkId' | 'chunkIndex' | 'source' | 'tableIndex' | 'tableHeaders'
  >[];
};

/** Shorter matches are more likely chance than the chunker's overlap. */
const MIN_OVERLAP_CHARS = 10;

/** How much of the start of `next` repeats the end of `previous`. */
function overlapLength(previous: string, next: string): number {
  for (
    let n = Math.min(previous.length, next.length);
    n >= MIN_OVERLAP_CHARS;
    n--
  ) {
    const shared = next.slice(0, n);
    // Whole words only, and no more than the chunker ever carries over
    if (
      previous.endsWith(shared) &&
      /^\s|^$/.test(next.slice(n)) &&
      /^$|\s$/.test(previous.slice(0, -n)) &&
      countTokens(shared) <= CHUNK_OVERLAP_TOKENS
    )
      return n;
  }
  return 0;
}

/**
 * Groups search hits by page. A page scores as its best chunk (a sum would
 * favour long pages) and reads in chunk order: its text, then its tables.
 * `hits` must be best first, as searchChunks returns them; so are the pages.
 */
export function mergeByPage(hits: ChunkHit[]): PageHit[] {
  const pages = new Map<string, ChunkHit[]>();
  for (const hit of hits) {
    const key = `${hit.versionId}:${hit.pageNumber}`;
    const page = pages.get(key);
    if (page) page.push(hit);
    else pages.set(key, [hit]);
  }

  return Array.from(pages.values(), (page) => {
    const [best] = page as [ChunkHit, ...ChunkHit[]];
    const ordered = [...page].sort((a, b) => a.chunkIndex - b.chunkIndex);
    let content = '';
    let previous: ChunkHit | undefined;
    for (const chunk of ordered) {
      const overlap =
        previous?.source === 'text' &&
        chunk.source === 'text' &&
        chunk.chunkIndex === previous.chunkIndex + 1
          ? overlapLength(previous.content, chunk.content)
          : 0;
      // The remainder after an overlap starts with its own whitespace
      content += overlap
        ? chunk.content.slice(overlap)
        : `${previous ? '\n\n' : ''}${chunk.content}`;
      previous = chunk;
    }
    return {
      documentId: best.documentId,
      versionId: best.versionId,
      versionNumber: best.versionNumber,
      title: best.title,
      filename: best.filename,
      sha256: best.sha256,
      pageNumber: best.pageNumber,
      score: best.score,
      content,
      chunks: ordered.map((c) => ({
        chunkId: c.chunkId,
        chunkIndex: c.chunkIndex,
        source: c.source,
        tableIndex: c.tableIndex,
        tableHeaders: c.tableHeaders,
      })),
    };
  });
}
