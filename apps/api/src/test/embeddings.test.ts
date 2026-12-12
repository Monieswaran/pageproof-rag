import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EMBEDDING_DIMENSIONS,
  EmbeddingError,
  embedTexts,
  MAX_INPUTS_PER_REQUEST,
  toBatches,
  type EmbedDeps,
} from '../modules/indexing/embeddings.js';

const KEY = 'test-key-do-not-leak-1234567890';
const vector = (seed: number) =>
  Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => (seed + i) / 1e4);

const json = (status: number, body: unknown, headers?: HeadersInit) =>
  new Response(JSON.stringify(body), { status, headers });

/** A fake Gemini: answers each request with `respond(inputs, attempt)`. */
function fakeApi(
  respond: (inputs: string[], call: number) => Response | Error,
) {
  const calls: {
    url: string;
    auth: string | null;
    inputs: string[];
    body: Record<string, unknown>;
  }[] = [];
  const sleeps: number[] = [];
  const deps: EmbedDeps = {
    fetch: async (url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        input: string[];
      } & Record<string, unknown>;
      const auth = new Headers(init?.headers).get('authorization');
      calls.push({ url: String(url), auth, inputs: body.input, body });
      expect(init?.signal).toBeInstanceOf(AbortSignal); // every request is timed out
      const result = respond(body.input, calls.length);
      if (result instanceof Error) throw result;
      return result;
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  };
  return { deps, calls, sleeps };
}

const ok = (inputs: string[]) =>
  json(200, {
    // Deliberately out of order: results must be matched by index
    data: inputs
      .map((_, index) => ({ index, embedding: vector(index) }))
      .reverse(),
  });

beforeEach(() => {
  process.env.GEMINI_API_KEY = KEY;
});
afterEach(() => {
  delete process.env.GEMINI_API_KEY;
});

describe('embedTexts', () => {
  it('fails safely when no API key is configured, without calling out', async () => {
    delete process.env.GEMINI_API_KEY;
    const api = fakeApi(ok);
    await expect(embedTexts(['a'], api.deps)).rejects.toMatchObject({
      code: 'not_configured',
      message: 'Embedding is not configured',
    });
    expect(api.calls).toHaveLength(0);
  });

  it('returns one 1536-number vector per input, in input order', async () => {
    const api = fakeApi(ok);
    const vectors = await embedTexts(['a', 'b', 'c'], api.deps);
    expect(vectors).toEqual([vector(0), vector(1), vector(2)]);
    expect(api.calls[0]?.body).toMatchObject({
      model: 'gemini-embedding-001',
      dimensions: 1536,
      encoding_format: 'float',
    });
    expect(api.calls[0]?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/openai/embeddings',
    );
    expect(api.calls[0]?.auth).toBe(`Bearer ${KEY}`);
  });

  // Gemini's real shape: the item at index 0 carries no index field
  const noFirstIndex = (second: number) => () =>
    json(200, {
      data: [
        { embedding: vector(0) },
        { index: second, embedding: vector(1) },
      ],
    });

  it('treats a missing index on the first item as 0', async () => {
    const api = fakeApi(noFirstIndex(1));
    await expect(embedTexts(['a', 'b'], api.deps)).resolves.toEqual([
      vector(0),
      vector(1),
    ]);
  });

  it.each([
    ['a duplicate of the implied 0', noFirstIndex(0)],
    [
      'no index after the first item',
      () =>
        json(200, {
          data: [
            { index: 1, embedding: vector(1) },
            { embedding: vector(0) },
          ],
        }),
    ],
  ])('rejects a response with %s', async (_label, respond) => {
    const api = fakeApi(respond);
    await expect(embedTexts(['a', 'b'], api.deps)).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it('batches by input count and keeps overall order', async () => {
    expect(MAX_INPUTS_PER_REQUEST).toBe(100);
    const api = fakeApi(ok);
    const texts = Array.from(
      { length: MAX_INPUTS_PER_REQUEST * 2 + 5 },
      (_, i) => `t${i}`,
    );
    const vectors = await embedTexts(texts, api.deps);
    expect(api.calls.map((c) => c.inputs.length)).toEqual([
      MAX_INPUTS_PER_REQUEST,
      MAX_INPUTS_PER_REQUEST,
      5,
    ]);
    expect(vectors).toHaveLength(texts.length);
    expect(vectors[MAX_INPUTS_PER_REQUEST]).toEqual(vector(0)); // first of batch 2
  });

  it('batches by total tokens', () => {
    const big = 'word '.repeat(450); // ~450 tokens
    const batches = toBatches(Array.from({ length: 250 }, () => big));
    expect(batches.length).toBeGreaterThan(1);
    expect(batches.flat()).toHaveLength(250);
  });

  it.each([
    [
      'a 429 rate limit',
      () => json(429, { error: { status: 'RESOURCE_EXHAUSTED' } }),
    ],
    ['a 500', () => json(500, {})],
    ['a 503', () => json(503, {})],
    ['a network error', () => new TypeError('fetch failed')],
    ['a timeout', () => new DOMException('timed out', 'TimeoutError')],
  ])('retries %s with backoff, then succeeds', async (_label, failure) => {
    const api = fakeApi((inputs, call) => (call < 3 ? failure() : ok(inputs)));
    await expect(embedTexts(['a'], api.deps)).resolves.toHaveLength(1);
    expect(api.calls).toHaveLength(3);
    expect(api.sleeps).toHaveLength(2);
    expect(api.sleeps[1]).toBeGreaterThan(api.sleeps[0] ?? 0);
  });

  it('honours Retry-After, capped', async () => {
    const api = fakeApi((inputs, call) =>
      call === 1 ? json(429, {}, { 'retry-after': '3' }) : ok(inputs),
    );
    await embedTexts(['a'], api.deps);
    expect(api.sleeps).toEqual([3000]);
  });

  it('gives up after 4 attempts', async () => {
    const api = fakeApi(() => json(503, {}));
    await expect(embedTexts(['a'], api.deps)).rejects.toMatchObject({
      code: 'http_503',
      message: 'The embedding service is unavailable',
    });
    expect(api.calls).toHaveLength(4);
  });

  it('gives up on a persistent 429 with a quota message', async () => {
    const api = fakeApi(() => json(429, {}));
    await expect(embedTexts(['a'], api.deps)).rejects.toMatchObject({
      code: 'http_429',
      message: 'The embedding service quota or rate limit was exceeded',
    });
    expect(api.calls).toHaveLength(4);
  });

  it.each([400, 401, 403])('does not retry a %i', async (status) => {
    const api = fakeApi(() => json(status, {}));
    await expect(embedTexts(['a'], api.deps)).rejects.toMatchObject({
      code: `http_${status}`,
    });
    expect(api.calls).toHaveLength(1);
  });

  it('never puts the key or the response body in the error', async () => {
    // An error body can quote part of the key
    const api = fakeApi(() =>
      json(401, {
        error: { message: `Incorrect API key provided: ${KEY}`, code: 'x' },
      }),
    );
    const err = await embedTexts(['secret document text'], api.deps).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(EmbeddingError);
    const shown = `${String(err)} ${JSON.stringify(err)} ${(err as Error).stack}`;
    expect(shown).not.toContain(KEY.slice(3, 12));
    expect(shown).not.toContain('secret document text');
    expect((err as Error).message).toBe(
      'The embedding service rejected the API key',
    );
  });

  const two = (a: unknown, b: unknown) =>
    json(200, {
      data: [
        { index: 0, embedding: a },
        { index: 1, embedding: b },
      ],
    });
  it.each([
    [
      'too few vectors',
      () => json(200, { data: [{ index: 0, embedding: vector(0) }] }),
    ],
    ['wrong dimensions', () => two(vector(0), [0.1, 0.2])],
    ['a non-number', () => two(vector(0), [...vector(1).slice(1), 'x'])],
    [
      'a duplicate index',
      () =>
        json(200, {
          data: [
            { index: 0, embedding: vector(0) },
            { index: 0, embedding: vector(1) },
          ],
        }),
    ],
    ['a non-JSON body', () => new Response('<html>', { status: 200 })],
  ])('rejects a response with %s', async (_label, respond) => {
    const api = fakeApi(respond);
    await expect(embedTexts(['a', 'b'], api.deps)).rejects.toMatchObject({
      code: 'invalid_response',
    });
    expect(api.calls).toHaveLength(1); // a malformed answer is not retried
  });
});
