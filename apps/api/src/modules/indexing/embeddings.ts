import { countTokens } from './chunking.js';

export const EMBEDDING_MODEL = 'text-embedding-3-small';
export const EMBEDDING_DIMENSIONS = 1536;

const ENDPOINT = 'https://api.openai.com/v1/embeddings';
// Conservative, well under OpenAI's per-request limits; chunks are ≤ 500 tokens.
export const MAX_INPUTS_PER_REQUEST = 256;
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

export type EmbedDeps = {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
};
const defaultDeps: EmbedDeps = {
  fetch: (...args) => fetch(...args),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * Embeds texts with text-embedding-3-small, in batches bounded by input count
 * and tokens, one batch at a time. Returns one 1536-number vector per text, in
 * input order. Throws EmbeddingError; nothing here logs, and no error carries
 * the API key, a response body or the input text.
 */
export async function embedTexts(
  texts: string[],
  deps: EmbedDeps = defaultDeps,
): Promise<number[][]> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey)
    throw new EmbeddingError('Embedding is not configured', 'not_configured');

  const vectors: number[][] = [];
  for (const batch of toBatches(texts))
    vectors.push(...(await embedBatch(batch, apiKey, deps)));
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
): Promise<number[][]> {
  for (let attempt = 1; ; attempt++) {
    const last = attempt >= MAX_ATTEMPTS;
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
          encoding_format: 'float',
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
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

    // Read OpenAI's error code and type to decide on a retry; the body is never
    // logged or stored (a 401 body echoes part of the key).
    const err = await res
      .json()
      .then((b: { error?: { code?: unknown; type?: unknown } }) => b?.error)
      .catch(() => undefined);
    // Out of credit: waiting never helps. OpenAI sends the type, and the code
    // is 'insufficient_quota' or 'credit_balance_exhausted'.
    const noCredit =
      err?.type === 'insufficient_quota' ||
      err?.code === 'insufficient_quota' ||
      err?.code === 'credit_balance_exhausted';
    const retryable = res.status >= 500 || (res.status === 429 && !noCredit);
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
  for (const item of data) {
    const { index, embedding } = item;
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
