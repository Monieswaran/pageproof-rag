import { describe, expect, it } from 'vitest';
import type { PageTable } from '../modules/documents/pdf-tables.js';
import {
  buildChunks,
  CHUNK_MAX_TOKENS,
  countTokens,
  splitText,
  tableChunks,
} from '../modules/indexing/chunking.js';

const sentence = (i: number) =>
  `Sentence number ${i} talks about quarterly revenue in some detail. `;
const longText = (n: number) =>
  Array.from({ length: n }, (_, i) => sentence(i)).join('');

const table = (over: Partial<PageTable> = {}): PageTable => ({
  pageNumber: 2,
  tableIndex: 0,
  headers: ['Region', 'Q1', 'Q2'],
  rows: [
    ['North', '1,200', '1,450'],
    ['South', '980', '1,010'],
  ],
  summary: 'Table on page 2 with 2 rows and 3 columns: Region, Q1, Q2.',
  ...over,
});

describe('splitText', () => {
  it('keeps short text as one chunk', () => {
    expect(splitText('  Hello world.  ')).toEqual(['Hello world.']);
    expect(splitText('   \n  ')).toEqual([]);
  });

  it('never exceeds the token limit and loses no sentence', () => {
    const text = longText(200);
    const chunks = splitText(text);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks)
      expect(countTokens(c)).toBeLessThanOrEqual(CHUNK_MAX_TOKENS);
    for (let i = 0; i < 200; i++)
      expect(chunks.some((c) => c.includes(`Sentence number ${i} `))).toBe(
        true,
      );
  });

  it('cuts at sentence boundaries, not mid-sentence', () => {
    for (const c of splitText(longText(200))) {
      expect(c).toMatch(/^Sentence number \d+ /);
      expect(c).toMatch(/detail\.$/);
    }
  });

  it('overlaps consecutive chunks by at most the overlap budget', () => {
    const chunks = splitText(longText(200), 100, 30);
    const numbers = (c: string) =>
      [...c.matchAll(/Sentence number (\d+) /g)].map((m) => Number(m[1]));
    for (let i = 1; i < chunks.length; i++) {
      const prev = numbers(chunks[i - 1] ?? '');
      const shared = numbers(chunks[i] ?? '').filter((n) => prev.includes(n));
      expect(shared.length).toBeGreaterThan(0); // context carries over
      const sharedTokens = shared.reduce(
        (sum, n) => sum + countTokens(sentence(n)),
        0,
      );
      expect(sharedTokens).toBeLessThanOrEqual(30);
    }
  });

  it('prefers paragraph breaks over sentence breaks', () => {
    const para = (p: number) => longText(20).replaceAll('Sentence', `P${p}`);
    const chunks = splitText(`${para(1)}\n\n${para(2)}`, 400, 0);
    expect(chunks.every((c) => !(c.includes('P1 ') && c.includes('P2 ')))).toBe(
      true,
    );
  });

  it('splits one unbroken run longer than the limit, losing nothing', () => {
    const url = `https://example.com/${'a1b2c3d4'.repeat(400)}`;
    const chunks = splitText(url, 100, 0);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join('')).toBe(url);
    for (const c of chunks) expect(countTokens(c)).toBeLessThanOrEqual(100);
  });

  it('does not recurse forever on a character larger than the budget', () => {
    expect(splitText('😀😀', 1, 0).join('')).toBe('😀😀');
  });

  it('treats special-token text in a document as plain text', () => {
    expect(splitText('before <|endoftext|> after')).toEqual([
      'before <|endoftext|> after',
    ]);
  });
});

describe('tableChunks', () => {
  it('labels the table, marks the summary as generated and lists headers and rows', () => {
    expect(tableChunks(table())).toEqual([
      [
        '[Table 1 on page 2]',
        'Summary (generated): Table on page 2 with 2 rows and 3 columns: Region, Q1, Q2.',
        'Columns: Region | Q1 | Q2',
        'North | 1,200 | 1,450',
        'South | 980 | 1,010',
      ].join('\n'),
    ]);
  });

  it('splits a large table by rows, repeating the label and headers', () => {
    const rows = Array.from({ length: 120 }, (_, i) => [
      `Region ${i}`,
      `${i * 10}`,
      `${i * 11}`,
    ]);
    const chunks = tableChunks(table({ rows }), 200);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(countTokens(c)).toBeLessThanOrEqual(200);
      expect(c).toContain('Columns: Region | Q1 | Q2');
    }
    expect(chunks[0]).toContain('Summary (generated)');
    expect(chunks[1]).toMatch(/^\[Table 1 on page 2\] \(continued\)/);
    expect(chunks[1]).not.toContain('Summary');
    // Every row appears exactly once
    for (let i = 0; i < 120; i++)
      expect(chunks.filter((c) => c.includes(`Region ${i} |`)).length).toBe(1);
  });

  it('handles a table too wide for its label, summary and headers to share a chunk', () => {
    const headers = Array.from(
      { length: 150 },
      (_, i) => `Column heading ${i}`,
    );
    const rows = Array.from({ length: 30 }, (_, r) =>
      headers.map((_, c) => `r${r}c${c}`),
    );
    const wide = table({
      headers,
      rows,
      summary: `Table on page 2 with 30 rows and 150 columns: ${headers.join(', ')}.`,
    });
    const chunks = tableChunks(wide);
    for (const c of chunks) {
      expect(countTokens(c)).toBeLessThanOrEqual(CHUNK_MAX_TOKENS);
      expect(c).toMatch(/^\[Table 1 on page 2\]/);
    }
    // Every cell survives, and no row is repeated
    for (let r = 0; r < 30; r++)
      for (const c of [0, 75, 149])
        expect(chunks.some((ch) => ch.includes(`r${r}c${c}`))).toBe(true);
    expect(chunks.filter((ch) => ch.includes('r7c0 ')).length).toBe(1);
  });

  it('omits the columns line for a table without headers', () => {
    const [chunk] = tableChunks(table({ headers: ['', '', ''] }));
    expect(chunk).not.toContain('Columns:');
  });
});

describe('buildChunks', () => {
  it('numbers chunks in page order, text before tables, never spanning pages', () => {
    const chunks = buildChunks(
      [
        { pageNumber: 3, content: 'Third page text.' },
        { pageNumber: 1, content: longText(120) },
        { pageNumber: 2, content: 'Second page text.' },
      ],
      [table({ pageNumber: 2, tableIndex: 1 }), table({ pageNumber: 2 })],
    );

    expect(chunks.map((c) => c.chunkIndex)).toEqual(chunks.map((_, i) => i));
    const summary = chunks.map((c) => [c.pageNumber, c.source, c.tableIndex]);
    const page1 = summary.filter(([p]) => p === 1);
    expect(page1.length).toBeGreaterThan(1);
    expect(summary.slice(page1.length)).toEqual([
      [2, 'text', null],
      [2, 'table', 0],
      [2, 'table', 1],
      [3, 'text', null],
    ]);
    // Text from one page never lands in another page's chunk
    for (const c of chunks.filter((c) => c.pageNumber !== 1))
      expect(c.content).not.toContain('Sentence number');
  });

  it('skips empty pages without renumbering the others', () => {
    const chunks = buildChunks(
      [
        { pageNumber: 1, content: 'One.' },
        { pageNumber: 2, content: '' },
        { pageNumber: 3, content: '  \n ' },
        { pageNumber: 4, content: 'Four.' },
      ],
      [],
    );
    expect(chunks.map((c) => [c.chunkIndex, c.pageNumber, c.content])).toEqual([
      [0, 1, 'One.'],
      [1, 4, 'Four.'],
    ]);
  });

  it('keeps a table found on a page with no other text', () => {
    const chunks = buildChunks(
      [{ pageNumber: 2, content: '' }],
      [table({ pageNumber: 2 })],
    );
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({
      pageNumber: 2,
      source: 'table',
      tableIndex: 0,
    });
  });
});
