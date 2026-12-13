'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

// Keep in step with MAX_QUERY_LENGTH in apps/api retrieval.routes.ts
const MAX_QUESTION_LENGTH = 1000;

// Mirrors ChatResponse in apps/api chat.service.ts
type Citation = {
  n: number;
  filename: string;
  pageNumber: number;
  quote: string;
};

type Answer = {
  status: 'answered' | 'no_evidence';
  answer: string;
  citations: Citation[];
  reason?: 'no_pages' | 'weak_evidence' | 'model' | 'unverified';
  degraded: boolean;
  notice?: string;
};

type Chat =
  | { state: 'idle' }
  | { state: 'loading'; question: string }
  | { state: 'error'; question: string; message: string }
  | { state: 'done'; question: string; result: Answer };

const hints = {
  no_pages:
    'Check that your documents show Processed in the library, or try other words.',
  weak_evidence: 'Nothing in your documents looked related to the question.',
  model: 'The closest pages do not answer it. Try asking more specifically.',
  unverified:
    'An answer was drafted, but its sources could not be verified, so it is not shown.',
} as const;

export function ChatPanel() {
  const router = useRouter();
  const [question, setQuestion] = useState('');
  const [chat, setChat] = useState<Chat>({ state: 'idle' });
  const loading = chat.state === 'loading';

  async function ask(asked: string) {
    setChat({ state: 'loading', question: asked });
    const fail = (message: string) =>
      setChat({ state: 'error', question: asked, message });
    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: asked }),
      });
      if (res.status === 401) return router.replace('/login');
      // The API explains its errors in JSON; the proxy's own are plain text
      const body = (await res.json().catch(() => null)) as
        (Answer & { error?: { message?: string } }) | null;
      if (!res.ok || !body)
        return fail(
          body?.error?.message ??
            'The request failed or took too long. Try again.',
        );
      setChat({ state: 'done', question: asked, result: body });
    } catch {
      fail('Could not reach the server. Try again.');
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const asked = question.trim();
    if (asked && !loading) void ask(asked);
  }

  return (
    <>
      <form
        onSubmit={onSubmit}
        className="mt-8 border border-forest/25 bg-white p-6 sm:p-8"
      >
        <label htmlFor="question" className="text-xl font-bold">
          Ask about your documents
        </label>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row">
          <input
            id="question"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={MAX_QUESTION_LENGTH}
            autoComplete="off"
            required
            className="min-w-0 flex-1 rounded-control border border-forest/40 px-4 py-3"
          />
          <button
            type="submit"
            disabled={loading || !question.trim()}
            className="rounded-control bg-forest px-5 py-3 font-bold text-white hover:bg-teal disabled:opacity-60"
          >
            {loading ? 'Asking…' : 'Ask'}
          </button>
        </div>
      </form>

      {chat.state !== 'idle' && (
        <section aria-labelledby="asked" className="mt-10">
          <h2 id="asked" className="text-2xl font-bold wrap-break-word">
            {chat.question}
          </h2>

          <p
            role="status"
            className={chat.state === 'loading' ? 'mt-4' : 'sr-only'}
          >
            {chat.state === 'loading'
              ? 'Searching your documents and writing an answer. This can take a minute or more.'
              : chat.state === 'done'
                ? 'Answer ready.'
                : ''}
          </p>

          {chat.state === 'error' && (
            <div className="mt-4 border border-forest/25 bg-white px-6 py-8">
              <p role="alert" className="font-bold text-red-800">
                {chat.message}
              </p>
              <button
                type="button"
                onClick={() => void ask(chat.question)}
                className="mt-4 rounded-control border border-forest px-3 py-1.5 font-bold hover:bg-paper"
              >
                Try again
              </button>
            </div>
          )}

          {chat.state === 'done' && <Result result={chat.result} />}
        </section>
      )}
    </>
  );
}

// Everything from the answer and the documents is rendered as plain text
function Result({ result }: { result: Answer }) {
  return (
    <>
      {result.degraded && (
        <p className="mt-4 border-l-2 border-teal pl-3 text-sm font-bold">
          {result.notice}
        </p>
      )}

      <div className="mt-4 border border-forest/25 bg-white p-6 sm:p-8">
        <p className="leading-relaxed whitespace-pre-wrap wrap-break-word">
          {result.answer}
        </p>
        {result.status === 'no_evidence' && result.reason && (
          <p className="mt-2 text-forest/75">{hints[result.reason]}</p>
        )}
      </div>

      {result.citations.length > 0 && (
        <>
          <h3 className="mt-8 text-xl font-bold">Sources</h3>
          <ul className="mt-3 divide-y divide-forest/15 border border-forest/25 bg-white">
            {result.citations.map((c, i) => (
              <li key={i} className="px-6 py-4">
                <p className="font-bold wrap-break-word">
                  [{c.n}] {c.filename}, page {c.pageNumber}
                </p>
                <blockquote className="mt-2 text-sm leading-relaxed wrap-break-word">
                  <span className="source-highlight">“{c.quote}”</span>
                </blockquote>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
