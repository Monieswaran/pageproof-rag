import { countTokens } from './chunking.js';

export const EMBEDDING_MODEL = 'gemini-embedding-001';
export const EMBEDDING_DIMENSIONS = 1536;

// Gemini's OpenAI-compatible endpoint
const ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/openai/embeddings';
// Conservative per-request limits; chunks are ≤ 500 tokens.
export const MAX_INPUTS_PER_REQUEST = 100;
export const MAX_TOKENS_PER_REQUEST = 100_000;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 4;
const MAX_BACKOFF_MS = 20_000;

/** An embedding failure. `message` is safe to store and show; `code` is safe to log. */
export class EmbeddingError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

/** How long one batch may try. Indexing runs in the background, so it can wait. */
export type EmbedLimits = { attempts: number; timeoutMs: number };
const INDEXING_LIMITS: EmbedLimits = {
  attempts: MAX_ATTEMPTS,
  timeoutMs: REQUEST_TIMEOUT_MS,
};

export type EmbedDeps = {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
};
export const defaultDeps: EmbedDeps = {
  fetch: (...args) => fetch(...args),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * Embeds texts with gemini-embedding-001, in batches bounded by input count
 * and tokens, one batch at a time. Returns one 1536-number vector per text, in
 * input order. Throws EmbeddingError; nothing here logs, and no error carries
 * the API key, a response body or the input text.
 */
export async function embedTexts(
  texts: string[],
  deps: EmbedDeps = defaultDeps,
  limits: EmbedLimits = INDEXING_LIMITS,
): Promise<number[][]> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey)
    throw new EmbeddingError('Embedding is not configured', 'not_configured');

  const vectors: number[][] = [];
  for (const batch of toBatches(texts))
    vectors.push(...(await embedBatch(batch, apiKey, deps, limits)));
  return vectors;
}

export function toBatches(texts: string[]): string[][] {
  const batches: string[][] = [];
  let batch: string[] = [];
  let tokens = 0;
  for (const text of texts) {
    const n = countTokens(text);
    if (
      batch.length &&
      (batch.length >= MAX_INPUTS_PER_REQUEST ||
        tokens + n > MAX_TOKENS_PER_REQUEST)
    ) {
      batches.push(batch);
      batch = [];
      tokens = 0;
    }
    batch.push(text);
    tokens += n;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

async function embedBatch(
  input: string[],
  apiKey: string,
  deps: EmbedDeps,
  limits: EmbedLimits,
): Promise<number[][]> {
  for (let attempt = 1; ; attempt++) {
    const last = attempt >= limits.attempts;
    let res: Response;
    try {
      res = await deps.fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: EMBEDDING_MODEL,
          input,
          dimensions: EMBEDDING_DIMENSIONS,
          encoding_format: 'float',
        }),
        signal: AbortSignal.timeout(limits.timeoutMs),
      });
    } catch {
      // Network error or timeout: always worth another try
      if (last)
        throw new EmbeddingError(
          'The embedding service could not be reached',
          'network',
        );
      await deps.sleep(backoff(attempt));
      continue;
    }

    if (res.ok) return parseVectors(res, input.length);

    // The error body is never read, logged or stored: it can quote the request
    await res.body?.cancel().catch(() => undefined);
    const retryable = res.status >= 500 || res.status === 429;
    if (retryable && !last) {
      await deps.sleep(retryAfter(res) ?? backoff(attempt));
      continue;
    }
    throw new EmbeddingError(messageFor(res.status), `http_${res.status}`);
  }
}

async function parseVectors(res: Response, expected: number) {
  const invalid = () =>
    new EmbeddingError(
      'The embedding service returned an invalid response',
      'invalid_response',
    );
  const body = (await res.json().catch(() => null)) as {
    data?: { index?: unknown; embedding?: unknown }[];
  } | null;
  const data = body?.data;
  if (!Array.isArray(data) || data.length !== expected) throw invalid();

  const vectors: number[][] = new Array(expected);
  for (const [position, item] of data.entries()) {
    const { embedding } = item;
    // Gemini leaves out a zero index, so only the first item may lack one
    const index = position === 0 && item.index === undefined ? 0 : item.index;
    if (
      typeof index !== 'number' ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= expected ||
      vectors[index] ||
      !Array.isArray(embedding) ||
      embedding.length !== EMBEDDING_DIMENSIONS ||
      !embedding.every((x) => typeof x === 'number' && Number.isFinite(x))
    )
      throw invalid();
    vectors[index] = embedding as number[];
  }
  return vectors;
}

function backoff(attempt: number) {
  return Math.min(
    MAX_BACKOFF_MS,
    1000 * 2 ** (attempt - 1) + Math.random() * 250,
  );
}

function retryAfter(res: Response) {
  const seconds = Number(res.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0
    ? Math.min(MAX_BACKOFF_MS, seconds * 1000)
    : undefined;
}

function messageFor(status: number) {
  if (status === 401 || status === 403)
    return 'The embedding service rejected the API key';
  if (status === 429)
    return 'The embedding service quota or rate limit was exceeded';
  if (status >= 500) return 'The embedding service is unavailable';
  return 'The embedding service rejected the request';
}
