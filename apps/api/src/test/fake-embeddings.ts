import { createHash } from 'node:crypto';
import { EMBEDDING_DIMENSIONS } from '../modules/indexing/embeddings.js';

/**
 * Stands in for Gemini in integration tests: a deterministic 1536-number vector
 * per text, so tests never call the network or need a key. Use with
 *   vi.mock('../modules/indexing/embeddings.js', async (orig) => ({
 *     ...(await orig()), embedTexts: vi.fn(fakeEmbed) }));
 */
export async function fakeEmbed(texts: string[]): Promise<number[][]> {
  return texts.map((text) => {
    const seed = createHash('sha256').update(text).digest();
    return Array.from(
      { length: EMBEDDING_DIMENSIONS },
      (_, i) => ((seed[i % seed.length] ?? 0) - 128) / 128,
    );
  });
}
