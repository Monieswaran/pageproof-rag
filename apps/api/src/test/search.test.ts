import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../app.js';
import { pool } from '../db.js';
import { embedTexts, EmbeddingError } from '../modules/indexing/embeddings.js';
import { waitForIndexing } from '../modules/indexing/indexing.service.js';
import { MAX_QUERY_LENGTH } from '../modules/retrieval/retrieval.routes.js';
import {
  QUERY_EMBED_LIMITS,
  SEARCH_RESULTS,
} from '../modules/retrieval/retrieval.service.js';
import { makePdf } from './pdf-fixture.js';

// Never call Gemini from tests: a deterministic fake stands in for embedTexts
vi.mock('../modules/indexing/embeddings.js', async (importOriginal) => {
  const { fakeEmbed } = await import('./fake-embeddings.js');
  return {
    ...(await importOriginal<
      typeof import('../modules/indexing/embeddings.js')
    >()),
    embedTexts: vi.fn(fakeEmbed),
  };
});

afterAll(async () => {
  await waitForIndexing();
  await pool.end();
});
beforeEach(async () => {
  await waitForIndexing();
  await pool.query('TRUNCATE users CASCADE');
  vi.mocked(embedTexts).mockClear();
  vi.restoreAllMocks();
});

async function signupCookie(email: string): Promise<string> {
  const res = await request(app)
    .post('/auth/signup')
    .send({ email, password: 'correct horse battery' });
  const session = ([] as string[])
    .concat(res.headers['set-cookie'] ?? [])
    .find((c) => c.startsWith('session='));
  if (!session) throw new Error('No session cookie set');
  return session.slice(0, session.indexOf(';'));
}

async function upload(cookie: string, pages: string[], name = 'report.pdf') {
  const res = await request(app)
    .post('/documents')
    .set('Cookie', cookie)
    .set('Content-Type', 'application/pdf')
    .set('X-Filename', name)
    .send(makePdf(pages.map((line) => [line])));
  expect(res.status).toBe(201);
  await waitForIndexing();
  return res.body.document.id as string;
}

const search = (cookie: string | undefined, body: object) => {
  const req = request(app).post('/search');
  return (cookie ? req.set('Cookie', cookie) : req).send(body);
};

type Result = {
  documentId: string;
  pageNumber: number;
  score: number;
  content: string;
};
const results = (res: request.Response) => res.body.results as Result[];

describe('POST /search', () => {
  it('requires a session', async () => {
    const res = await search(undefined, { query: 'kettle' });
    expect(res.status).toBe(401);
    expect(embedTexts).not.toHaveBeenCalled();
  });

  it('rejects invalid input without calling the embedding service', async () => {
    const ada = await signupCookie('ada@example.com');
    const bad = [
      {},
      { query: 7 },
      { query: '   ' },
      { query: 'a'.repeat(MAX_QUERY_LENGTH + 1) },
      { query: 'a\0b' },
      ['kettle'],
    ];
    for (const body of bad) {
      const res = await search(ada, body);
      expect(res.status).toBe(400);
      expect(res.body.error.message).toEqual(expect.any(String));
    }
    const malformed = await request(app)
      .post('/search')
      .set('Cookie', ada)
      .set('Content-Type', 'application/json')
      .send('{');
    expect(malformed.status).toBe(400);
    const noBody = await request(app).post('/search').set('Cookie', ada);
    expect(noBody.status).toBe(400);
    expect(embedTexts).not.toHaveBeenCalled();
  });

  it('returns ranked pages with their sources', async () => {
    const ada = await signupCookie('ada@example.com');
    const documentId = await upload(ada, ['kettle warranty', 'toaster']);
    vi.mocked(embedTexts).mockClear();

    const res = await search(ada, { query: '  kettle  ' });

    expect(res.status).toBe(200);
    expect(res.body.degraded).toBe(false);
    expect(res.body).not.toHaveProperty('notice');
    expect(res.body.results[0]).toMatchObject({
      documentId,
      versionId: expect.any(String),
      versionNumber: 1,
      title: 'report',
      filename: 'report.pdf',
      pageNumber: 1,
      content: 'kettle warranty',
      chunks: [{ chunkId: expect.any(String), source: 'text' }],
    });
    const scores = results(res).map((r) => r.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(embedTexts).toHaveBeenCalledExactlyOnceWith(
      ['kettle'],
      expect.anything(),
      QUERY_EMBED_LIMITS,
    );
  });

  it(`returns at most ${SEARCH_RESULTS} pages`, async () => {
    const ada = await signupCookie('ada@example.com');
    await upload(
      ada,
      Array.from({ length: SEARCH_RESULTS + 3 }, (_, i) => `kettle ${i}`),
    );

    const res = await search(ada, { query: 'kettle' });

    expect(results(res)).toHaveLength(SEARCH_RESULTS);
    expect(new Set(results(res).map((r) => r.pageNumber)).size).toBe(
      SEARCH_RESULTS,
    );
  });

  it('never returns another user’s pages, in either mode', async () => {
    const ada = await signupCookie('ada@example.com');
    const bob = await signupCookie('bob@example.com');
    await upload(bob, ['kettle of bob']);

    expect(results(await search(ada, { query: 'kettle' }))).toEqual([]);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(embedTexts).mockRejectedValueOnce(
      new EmbeddingError('x', 'network'),
    );
    expect(results(await search(ada, { query: 'kettle' }))).toEqual([]);
  });

  it('returns each page once for a file uploaded twice', async () => {
    const ada = await signupCookie('ada@example.com');
    await upload(ada, ['kettle', 'toaster'], 'first.pdf');
    await upload(ada, ['kettle', 'toaster'], 'second.pdf');

    const res = await search(ada, { query: 'kettle' });

    expect(
      results(res)
        .map((r) => r.pageNumber)
        .sort(),
    ).toEqual([1, 2]);
  });

  it('skips documents with no active version', async () => {
    const ada = await signupCookie('ada@example.com');
    await upload(ada, ['kettle']);
    await pool.query('UPDATE document_versions SET is_active = false');

    expect(results(await search(ada, { query: 'kettle' }))).toEqual([]);
  });
});

describe('POST /search without query embedding', () => {
  it('falls back to keywords, says so, and logs only the code', async () => {
    const ada = await signupCookie('ada@example.com');
    await upload(ada, ['kettle warranty', 'toaster manual']);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(embedTexts).mockRejectedValueOnce(
      new EmbeddingError('provider detail', 'http_429'),
    );

    const res = await search(ada, { query: 'kettle secret' });

    expect(res.status).toBe(200);
    expect(res.body.degraded).toBe(true);
    expect(res.body.notice).toMatch(/keywords only/);
    expect(results(res).map((r) => r.content)).toEqual(['kettle warranty']);
    expect(log.mock.calls).toEqual([['Query embedding failed: http_429']]);
  });

  it('answers 500, not degraded, for an unexpected error', async () => {
    const ada = await signupCookie('ada@example.com');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(embedTexts).mockRejectedValueOnce(new Error('boom detail'));

    const res = await search(ada, { query: 'kettle' });

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { message: 'Internal server error' } });
  });
});

describe('query embedding limits', () => {
  // The real function, with a fake network
  const real = () =>
    vi.importActual<typeof import('../modules/indexing/embeddings.js')>(
      '../modules/indexing/embeddings.js',
    );

  it('tries once, without retrying or sleeping', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-key');
    const fetch = vi.fn(async () => new Response('', { status: 503 }));
    const sleep = vi.fn(async () => {});

    await expect(
      (await real()).embedTexts(['q'], { fetch, sleep }, QUERY_EMBED_LIMITS),
    ).rejects.toMatchObject({ code: 'http_503' });

    expect(fetch).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it('aborts a request that hangs', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-key');
    const hang: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error()));
      });

    await expect(
      (await real()).embedTexts(
        ['q'],
        { fetch: hang, sleep: async () => {} },
        { attempts: 1, timeoutMs: 20 },
      ),
    ).rejects.toMatchObject({ code: 'network' });
    vi.unstubAllEnvs();
  });
});
