import { setTimeout as delay } from 'node:timers/promises';

// Gemini's OpenAI-compatible endpoint, as for embeddings
const ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
export const CHAT_MODEL = 'gemini-3.8-flash';
/** gemini-3.8-flash rejects 'minimal'. */
export const REASONING_EFFORT = 'low';
/** For the whole call, the retry included. */
export const CHAT_TIMEOUT_MS = 90_000;
/** A 503 is Gemini being briefly busy; it comes back fast, so one more try is cheap. */
const RETRY_DELAY_MS = 1_000;

/** An answer-generation failure. `message` is safe to show; `code` is safe to log. */
export class GenerationError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

export const invalidReply = (code = 'invalid_response') =>
  new GenerationError('The answer service returned an invalid response', code);

export type ChatMessage = { role: 'system' | 'user'; content: string };

export type GenerateDeps = {
  fetch: typeof fetch;
  timeoutMs: number;
  retryDelayMs: number;
};
const defaultDeps: GenerateDeps = {
  fetch: (...args) => fetch(...args),
  timeoutMs: CHAT_TIMEOUT_MS,
  retryDelayMs: RETRY_DELAY_MS,
};

// The shape is also validated on receipt: the service does not always enforce it
const RESPONSE_FORMAT = {
  type: 'json_schema',
  json_schema: {
    name: 'cited_answer',
    strict: true,
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['answerable', 'answer', 'citations'],
      properties: {
        answerable: { type: 'boolean' },
        answer: { type: 'string' },
        citations: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['source', 'quote'],
            properties: {
              source: { type: 'integer' },
              quote: { type: 'string' },
            },
          },
        },
      },
    },
  },
};

/**
 * Asks Gemini and returns the reply's text, trying a second time only after an
 * HTTP 503. A 429 is usually spent quota, and other failures would only add
 * waiting. Throws GenerationError;
 * nothing here logs, and no error carries the key, a response body or the
 * messages.
 */
export async function generate(
  messages: ChatMessage[],
  deps: GenerateDeps = defaultDeps,
): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey)
    throw new GenerationError(
      'Answer generation is not configured',
      'not_configured',
    );

  const signal = AbortSignal.timeout(deps.timeoutMs);
  const unreachable = () =>
    signal.aborted
      ? new GenerationError(
          'The answer service took too long to respond',
          'timeout',
        )
      : new GenerationError(
          'The answer service could not be reached',
          'network',
        );

  const send = async () => {
    try {
      return await deps.fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: CHAT_MODEL,
          reasoning_effort: REASONING_EFFORT,
          response_format: RESPONSE_FORMAT,
          messages,
        }),
        // One signal for both tries: the retry gets only the time left
        signal,
      });
    } catch {
      throw unreachable();
    }
  };

  let res = await send();
  if (res.status === 503) {
    await res.body?.cancel().catch(() => undefined);
    await delay(deps.retryDelayMs, undefined, { signal }).catch(() => {
      throw unreachable();
    });
    res = await send();
  }

  if (!res.ok) {
    // The error body is never read: it can quote the request
    await res.body?.cancel().catch(() => undefined);
    throw new GenerationError(messageFor(res.status), `http_${res.status}`);
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    // The timeout also covers reading the body
    throw signal.aborted ? unreachable() : invalidReply();
  }
  const choice = (
    body as {
      choices?: { finish_reason?: unknown; message?: { content?: unknown } }[];
    } | null
  )?.choices?.[0];
  // 'length' or a safety block leaves a cut or missing answer
  if (choice && choice.finish_reason !== 'stop')
    throw invalidReply('incomplete');
  const content = choice?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw invalidReply();
  return content;
}

function messageFor(status: number) {
  if (status === 401 || status === 403)
    return 'The answer service rejected the API key';
  if (status === 429)
    return 'The answer service quota or rate limit was exceeded';
  if (status >= 500) return 'The answer service is unavailable';
  return 'The answer service rejected the request';
}
