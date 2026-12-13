import { describe, expect, it } from 'vitest';
import { splitText } from '../modules/indexing/chunking.js';
import type { ChunkHit } from '../modules/retrieval/retrieval.repository.js';
import { mergeByPage } from '../modules/retrieval/retrieval.service.js';

const hit = (over: Partial<ChunkHit>): ChunkHit => ({
  chunkId: String(over.chunkIndex ?? 0),
  documentId: 'doc',
  versionId: 'v1',
  versionNumber: 1,
  title: 'report',
  filename: 'report.pdf',
  sha256: 'a'.repeat(64),
  pageNumber: 1,
  chunkIndex: 0,
  source: 'text',
  tableIndex: null,
  tableHeaders: null,
  content: 'text',
  score: 0.01,
  vectorRank: 1,
  distance: 0,
  keywordRank: null,
  ...over,
});

describe('mergeByPage', () => {
  it('rebuilds a page from the chunker’s chunks without the overlap', () => {
    const text = Array.from(
      { length: 200 },
      (_, i) => `Sentence number ${i} is here.`,
    ).join(' ');
    const parts = splitText(text);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join(' ').length).toBeGreaterThan(text.length); // they overlap

    const [page] = mergeByPage(
      parts.map((content, chunkIndex) => hit({ content, chunkIndex })),
    );

    expect(page?.content).toBe(text);
  });

  it('keeps repeats between chunks that are not neighbours', () => {
    const content = 'the same long sentence';
    const [page] = mergeByPage([
      hit({ content, chunkIndex: 0 }),
      hit({ content, chunkIndex: 2 }),
    ]);

    expect(page?.content).toBe(`${content}\n\n${content}`);
  });

  it('groups by document version and page, best page first', () => {
    const pages = mergeByPage([
      hit({ content: 'p2 table', pageNumber: 2, chunkIndex: 3, score: 0.9 }),
      hit({ content: 'other doc', versionId: 'v9', score: 0.5 }),
      hit({ content: 'p1', score: 0.4 }),
      hit({ content: 'p2 text', pageNumber: 2, chunkIndex: 2, score: 0.1 }),
    ]);

    expect(pages.map((p) => [p.versionId, p.pageNumber, p.score])).toEqual([
      ['v1', 2, 0.9],
      ['v9', 1, 0.5],
      ['v1', 1, 0.4],
    ]);
    expect(pages[0]?.content).toBe('p2 text\n\np2 table');
  });

  it('keeps the closest distance and whether any word matched', () => {
    const [page] = mergeByPage([
      hit({ chunkIndex: 0, distance: null, keywordRank: 1 }),
      hit({ chunkIndex: 1, distance: 0.4 }),
      hit({ chunkIndex: 2, distance: 0.2 }),
    ]);
    const [far] = mergeByPage([hit({ distance: null })]);

    expect(page).toMatchObject({ distance: 0.2, keywordMatch: true });
    expect(far).toMatchObject({ distance: null, keywordMatch: false });
  });

  it('keeps what a citation needs', () => {
    const table = hit({
      chunkId: '8',
      chunkIndex: 1,
      pageNumber: 4,
      source: 'table',
      tableIndex: 0,
      tableHeaders: ['Region'],
    });

    expect(mergeByPage([table])).toEqual([
      {
        documentId: 'doc',
        versionId: 'v1',
        versionNumber: 1,
        title: 'report',
        filename: 'report.pdf',
        sha256: 'a'.repeat(64),
        pageNumber: 4,
        score: 0.01,
        content: 'text',
        distance: 0,
        keywordMatch: false,
        chunks: [
          {
            chunkId: '8',
            chunkIndex: 1,
            source: 'table',
            tableIndex: 0,
            tableHeaders: ['Region'],
          },
        ],
      },
    ]);
    expect(mergeByPage([])).toEqual([]);
  });
});
