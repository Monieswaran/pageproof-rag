import type { PageTable } from '../documents/pdf-tables.js';
import {
  countTokens as count,
  isWithinTokenLimit,
} from 'gpt-tokenizer/encoding/cl100k_base';

/** cl100k_base approximates the embedding model's tokens. Document text is data, so text like
 * "<|endoftext|>" is counted as plain text instead of throwing. */
const asText = { disallowedSpecial: new Set<string>() };
export const countTokens = (text: string) => count(text, asText);
const fits = (text: string, max: number) =>
  isWithinTokenLimit(text, max, asText) !== false;

export const CHUNK_MAX_TOKENS = 500;
export const CHUNK_OVERLAP_TOKENS = 50;
/** Least room a table chunk keeps for rows after its label and headers. */
const MIN_ROW_ROOM = 50;

export type PageText = { pageNumber: number; content: string };

export type Chunk = {
  chunkIndex: number;
  pageNumber: number;
  source: 'text' | 'table';
  tableIndex: number | null;
  content: string;
};

// Coarsest first: paragraphs, lines, sentences, words.
const SEPARATORS = [/(?<=\n\n)/, /(?<=\n)/, /(?<=[.!?…]["')\]]?\s)/, /(?<=\s)/];

/**
 * Splits text into pieces of at most `max` tokens at the coarsest boundary that
 * works. Pieces keep their separators, so joining them gives back the text.
 * Only a single "word" longer than `max` is cut mid-word, by characters.
 */
function splitUnits(text: string, max: number, level = 0): string[] {
  if (fits(text, max)) return [text];
  const separator = SEPARATORS[level];
  if (!separator) {
    // One unbroken run (e.g. a long URL): halve it until each half fits.
    // By code points, so a surrogate pair is never cut in two.
    const chars = Array.from(text);
    if (chars.length <= 1) return [text]; // one character cannot be split further
    const mid = Math.ceil(chars.length / 2);
    return [
      ...splitUnits(chars.slice(0, mid).join(''), max, level),
      ...splitUnits(chars.slice(mid).join(''), max, level),
    ];
  }
  return text
    .split(separator)
    .filter((part) => part.length > 0)
    .flatMap((part) => splitUnits(part, max, level + 1));
}

/**
 * Packs text into chunks of at most `max` tokens, each starting with up to
 * `overlap` tokens from the end of the previous chunk, so a sentence cut at a
 * boundary still appears whole in one of them.
 */
export function splitText(
  text: string,
  max = CHUNK_MAX_TOKENS,
  overlap = CHUNK_OVERLAP_TOKENS,
): string[] {
  const units = splitUnits(text, max);
  const chunks: string[] = [];
  let current: string[] = [];
  let fresh = 0; // units in `current` not yet emitted in an earlier chunk

  const flush = () => {
    const content = current.join('').trim();
    if (content && fresh > 0) chunks.push(content);
    // Carry whole trailing units, up to `overlap` tokens, into the next chunk
    const carried: string[] = [];
    let tokens = 0;
    for (let i = current.length - 1; i > 0; i--) {
      const unit = current[i] ?? '';
      tokens += countTokens(unit);
      if (tokens > overlap) break;
      carried.unshift(unit);
    }
    current = carried;
    fresh = 0;
  };

  for (const unit of units) {
    if (!fits([...current, unit].join(''), max)) {
      flush();
      // The carried overlap must still leave room for the new unit
      while (current.length && !fits([...current, unit].join(''), max))
        current.shift();
    }
    current.push(unit);
    fresh++;
  }
  flush();
  return chunks;
}

/**
 * A table as text: a label marking the summary as generated (not quoted from
 * the document), the headers, then one line per row. A large table is split by
 * rows, and every part repeats the label and headers.
 */
export function tableChunks(
  table: PageTable,
  max = CHUNK_MAX_TOKENS,
): string[] {
  const label = `[Table ${table.tableIndex + 1} on page ${table.pageNumber}]`;
  const header = table.headers.some((h) => h)
    ? `Columns: ${table.headers.join(' | ')}`
    : '';
  const lines = table.rows.map((row) => row.join(' | '));
  const summary = `Summary (generated): ${table.summary}`;
  const continued = `${label} (continued)`;
  let first = [label, summary, header];
  let next = [continued, header];

  const chunks: string[] = [];
  const roomAfter = (prefix: string[]) =>
    max - countTokens(prefix.filter((l) => l).join('\n')) - 1;
  // A wide table's summary and column list can crowd out its rows: give them
  // chunks of their own instead, so every row chunk keeps real room.
  if (roomAfter(first) < MIN_ROW_ROOM) {
    for (const part of splitText(summary, roomAfter([label]), 0))
      chunks.push(`${label}\n${part}`);
    first = next;
  }
  if (roomAfter(next) < MIN_ROW_ROOM) {
    for (const part of splitText(header, roomAfter([continued]), 0))
      chunks.push(`${chunks.length ? continued : label}\n${part}`);
    first = [chunks.length ? continued : label];
    next = [continued];
  }

  let prefix = first;
  let body: string[] = [];
  const render = (rows: string[]) =>
    [...prefix, ...rows].filter((l) => l).join('\n');

  for (const line of lines) {
    if (fits(render([...body, line]), max)) {
      body.push(line);
      continue;
    }
    if (body.length) {
      chunks.push(render(body));
      prefix = next;
      body = [];
    }
    if (fits(render([line]), max)) body.push(line);
    else {
      // One row too long for a chunk: split the row itself
      const room = max - countTokens(render([])) - 1;
      for (const part of splitText(line, room, 0)) chunks.push(render([part]));
      prefix = next;
    }
  }
  if (body.length || chunks.length === 0) chunks.push(render(body));
  return chunks;
}

/**
 * All chunks of a version, in a fixed order: by page, then the page's text
 * chunks, then its table chunks. A chunk never spans two pages, so its page
 * number is an exact citation. Empty pages produce no chunks.
 */
export function buildChunks(pages: PageText[], tables: PageTable[]): Chunk[] {
  const chunks: Chunk[] = [];
  const sortedPages = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  for (const page of sortedPages) {
    for (const content of splitText(page.content))
      chunks.push({
        chunkIndex: chunks.length,
        pageNumber: page.pageNumber,
        source: 'text',
        tableIndex: null,
        content,
      });
    const pageTables = tables
      .filter((t) => t.pageNumber === page.pageNumber)
      .sort((a, b) => a.tableIndex - b.tableIndex);
    for (const table of pageTables)
      for (const content of tableChunks(table))
        chunks.push({
          chunkIndex: chunks.length,
          pageNumber: page.pageNumber,
          source: 'table',
          tableIndex: table.tableIndex,
          content,
        });
  }
  return chunks;
}
