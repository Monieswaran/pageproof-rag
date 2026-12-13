import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../app.js';
import { pool } from '../db.js';
import { CHAT_RATE_LIMIT } from '../modules/chat/chat.routes.js';
import {
  MAX_DISTANCE,
  NO_EVIDENCE_ANSWER,
} from '../modules/chat/chat.service.js';
import { generate, GenerationError } from '../modules/chat/gemini-chat.js';
import { embedTexts, EmbeddingError } from '../modules/indexing/embeddings.js';
import { waitForIndexing } from '../modules/indexing/indexing.service.js';
import { MAX_QUERY_LENGTH } from '../modules/retrieval/retrieval.routes.js';
import { search } from '../modules/retrieval/retrieval.service.js';
import { makePdf } from './pdf-fixture.js';

// Never call Gemini from tests. With the fake embeddings a question equal to a
// page's text is at distance 0 from it, and any other text about 1.
vi.mock('../modules/indexing/embeddings.js', async (importOriginal) => {
  const { fakeEmbed } = await import('./fake-embeddings.js');
  return {
    ...(await importOriginal<
      typeof import('../modules/indexing/embeddings.js')
    >()),
    embedTexts: vi.fn(fakeEmbed),
  };
});
vi.mock('../modules/chat/gemini-chat.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../modules/chat/gemini-chat.js')>()),
  generate: vi.fn(),
}));

afterAll(async () => {
  await waitForIndexing();
  await pool.end();
});
beforeEach(async () => {
  await waitForIndexing();
  await pool.query('TRUNCATE users CASCADE');
  vi.restoreAllMocks();
  vi.mocked(generate).mockReset();
  vi.mocked(embedTexts).mockClear();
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
  vi.mocked(embedTexts).mockClear();
  return res.body.document.id as string;
}

const chat = (cookie: string | undefined, body: object) => {
  const req = request(app).post('/chat');
  return (cookie ? req.set('Cookie', cookie) : req).send(body);
};

const SHIPPED = 'The warehouse shipped 900 parcels';
const KETTLE = 'The kettle holds two litres';
const question = 'How many parcels were shipped?';

const modelReplies = (quote: string, answer = 'It was 900 [1].') =>
  vi.mocked(generate).mockResolvedValue(
    JSON.stringify({
      answerable: true,
      answer,
      citations: [{ source: 1, quote }],
    }),
  );
/** What the model was shown. */
const prompt = () => vi.mocked(generate).mock.calls[0]?.[0][1]?.content ?? '';

const refusal = (reason: string) => ({
  status: 'no_evidence',
  answer: NO_EVIDENCE_ANSWER,
  citations: [],
  reason,
});

describe('POST /chat', () => {
  it('requires a session', async () => {
    const res = await chat(undefined, { question });
    expect(res.status).toBe(401);
    expect(embedTexts).not.toHaveBeenCalled();
  });

  it('rejects invalid questions before spending anything', async () => {
    const ada = await signupCookie('ada@example.com');
    for (const body of [
      {},
      { question: 7 },
      { question: '  ' },
      { question: 'a'.repeat(MAX_QUERY_LENGTH + 1) },
      { question: 'a\0b' },
      { query: 'parcels' },
    ]) {
      const res = await chat(ada, body);
      expect(res.status).toBe(400);
      expect(res.body.error.message).toMatch(/^Question/);
    }
    expect(embedTexts).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

  it('answers with the file and physical page from the database', async () => {
    const ada = await signupCookie('ada@example.com');
    const documentId = await upload(ada, ['Cover sheet', SHIPPED]);
    modelReplies(SHIPPED);

    // The page's own text: only it is close enough, and it shares words
    const res = await chat(ada, { question: SHIPPED });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'answered',
      answer: 'It was 900 [1].',
      citations: [
        {
          n: 1,
          documentId,
          versionId: expect.any(String),
          versionNumber: 1,
          title: 'report',
          filename: 'report.pdf',
          pageNumber: 2,
          quote: SHIPPED,
        },
      ],
      degraded: false,
    });
    expect(generate).toHaveBeenCalledOnce();
    // The unrelated page is neither close nor a word match
    expect(prompt()).not.toContain('Cover sheet');
  });

  it('asks about a page a word matched, however distant', async () => {
    const ada = await signupCookie('ada@example.com');
    await upload(ada, [SHIPPED]);
    modelReplies(SHIPPED);

    const res = await chat(ada, { question });

    expect(res.body.status).toBe('answered');
  });
});

describe('POST /chat without evidence', () => {
  it('refuses without asking when the library is empty', async () => {
    const ada = await signupCookie('ada@example.com');
    const res = await chat(ada, { question });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ...refusal('no_pages'), degraded: false });
    expect(generate).not.toHaveBeenCalled();
  });

  it('refuses without asking when nothing is close or matching', async () => {
    const ada = await signupCookie('ada@example.com');
    await upload(ada, [SHIPPED]);

    const res = await chat(ada, { question: 'zeppelin altitude' });

    expect(res.body).toEqual({ ...refusal('weak_evidence'), degraded: false });
    expect(generate).not.toHaveBeenCalled();
  });

  it('passes on the model’s refusal', async () => {
    const ada = await signupCookie('ada@example.com');
    await upload(ada, [SHIPPED]);
    vi.mocked(generate).mockResolvedValue(
      '{"answerable":false,"answer":"","citations":[]}',
    );

    const res = await chat(ada, { question });

    expect(res.body).toMatchObject(refusal('model'));
  });

  it('rejects the whole answer for one unsupported marker', async () => {
    const ada = await signupCookie('ada@example.com');
    await upload(ada, [SHIPPED]);
    modelReplies(SHIPPED, 'It was 900 [1]. Sales doubled [2].');

    const res = await chat(ada, { question });

    expect(res.body).toMatchObject(refusal('unverified'));
    expect(JSON.stringify(res.body)).not.toContain('doubled');
  });
});

describe('POST /chat identity questions', () => {
  const RESUME = 'ADA EXAMPLE, software engineer, Springfield';
  const nameReply = () =>
    modelReplies('ADA EXAMPLE', 'The name is Ada Example [1].');
  const userId = async (email: string): Promise<string> =>
    (await pool.query('SELECT id FROM users WHERE email = $1', [email])).rows[0]
      .id;

  it.each([
    'What is the name?',
    'What is my name?',
    'What is the name in my resume?',
    'Who is the candidate?',
    'Whose resume is this?',
  ])('answers "%s" with a verified citation', async (q) => {
    const ada = await signupCookie('ada@example.com');
    await upload(ada, [RESUME], 'resume.pdf');
    // The bug's condition, or this proves nothing: no word and not close
    const [hit] = (await search(await userId('ada@example.com'), q)).results;
    expect(hit?.keywordMatch).toBe(false);
    expect(hit?.distance).toBeGreaterThan(MAX_DISTANCE);
    nameReply();

    const res = await chat(ada, { question: q });

    expect(res.body).toMatchObject({
      status: 'answered',
      citations: [
        { filename: 'resume.pdf', pageNumber: 1, quote: 'ADA EXAMPLE' },
      ],
    });
  });

  it('shows the model one page only', async () => {
    const ada = await signupCookie('ada@example.com');
    await upload(ada, [RESUME, KETTLE]);
    nameReply();

    await chat(ada, { question: 'What is the name?' });

    expect(generate).toHaveBeenCalledOnce();
    expect(prompt()).toContain('<<<SOURCE 1 ');
    expect(prompt()).not.toContain('<<<SOURCE 2 ');
  });

  it.each([
    'What is the capital of France?',
    'What is the name of the capital of France?',
    'Who won the world cup?',
  ])('still refuses "%s" without asking', async (q) => {
    const ada = await signupCookie('ada@example.com');
    await upload(ada, [RESUME]);

    const res = await chat(ada, { question: q });

    expect(res.body).toMatchObject(refusal('weak_evidence'));
    expect(generate).not.toHaveBeenCalled();
  });

  it('still checks the quote against the page', async () => {
    const ada = await signupCookie('ada@example.com');
    await upload(ada, [RESUME]);
    modelReplies('GRACE INVENTED', 'The name is Grace [1].');

    const res = await chat(ada, { question: 'What is the name?' });

    expect(res.body).toMatchObject(refusal('unverified'));
  });

  it('never falls back to another user’s page or an inactive version', async () => {
    const ada = await signupCookie('ada@example.com');
    await upload(ada, [RESUME]);
    const bob = await signupCookie('bob@example.com');
    const ask = () => chat(bob, { question: 'What is my name?' });

    expect((await ask()).body).toMatchObject(refusal('no_pages'));

    await upload(bob, [KETTLE]);
    await pool.query(
      'UPDATE document_versions SET is_active = false WHERE user_id = $1',
      [await userId('bob@example.com')],
    );
    expect((await ask()).body).toMatchObject(refusal('no_pages'));
    expect(generate).not.toHaveBeenCalled();
  });
});

describe('POST /chat isolation', () => {
  it('never shows or cites another user’s pages', async () => {
    const ada = await signupCookie('ada@example.com');
    const bob = await signupCookie('bob@example.com');
    await upload(bob, ['Bob secret: parcels shipped to Oslo'], 'bob.pdf');
    await upload(ada, [SHIPPED]);
    modelReplies('Bob secret: parcels shipped to Oslo');

    const res = await chat(ada, { question });

    expect(prompt()).toContain(SHIPPED);
    expect(prompt()).not.toContain('Oslo');
    expect(res.body).toMatchObject(refusal('unverified'));
    expect(JSON.stringify(res.body)).not.toContain('bob');
  });

  it('ignores a version that is not active', async () => {
    const ada = await signupCookie('ada@example.com');
    await upload(ada, [SHIPPED]);
    await pool.query('UPDATE document_versions SET is_active = false');

    const res = await chat(ada, { question });

    expect(res.body).toMatchObject(refusal('no_pages'));
    expect(generate).not.toHaveBeenCalled();
  });

  it('shows a file uploaded twice to the model once', async () => {
    const ada = await signupCookie('ada@example.com');
    await upload(ada, [SHIPPED], 'first.pdf');
    await upload(ada, [SHIPPED], 'second.pdf');
    modelReplies(SHIPPED);

    await chat(ada, { question });

    expect(prompt().match(/<<<SOURCE /g)).toHaveLength(1);
  });
});

describe('POST /chat failures', () => {
  it('still answers from keywords when the question cannot be embedded', async () => {
    const ada = await signupCookie('ada@example.com');
    await upload(ada, [SHIPPED, KETTLE]);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(embedTexts).mockRejectedValueOnce(
      new EmbeddingError('x', 'network'),
    );
    modelReplies(SHIPPED);

    const res = await chat(ada, { question });

    expect(res.body).toMatchObject({ status: 'answered', degraded: true });
    expect(res.body.notice).toMatch(/keywords only/);
  });

  it.each([
    ['timeout', 504],
    ['not_configured', 503],
    ['network', 503],
    ['http_401', 503],
    ['http_429', 503],
    ['http_500', 503],
    ['http_400', 502],
    ['invalid_response', 502],
    ['incomplete', 502],
  ])('answers %s with %i and logs only the code', async (code, status) => {
    const ada = await signupCookie('ada@example.com');
    await upload(ada, [SHIPPED]);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(generate).mockRejectedValue(
      new GenerationError('A safe message', code),
    );

    const res = await chat(ada, { question });

    expect(res.status).toBe(status);
    expect(res.body).toEqual({ error: { message: 'A safe message' } });
    expect(log.mock.calls).toEqual([[`Answer generation failed: ${code}`]]);
  });

  it('answers 502 to a reply that is not the expected JSON', async () => {
    const ada = await signupCookie('ada@example.com');
    await upload(ada, [SHIPPED]);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(generate).mockResolvedValue('Sure! The answer is 900.');

    const res = await chat(ada, { question });

    expect(res.status).toBe(502);
    expect(JSON.stringify(res.body)).not.toContain('900');
  });

  it('answers 500 for an unexpected error', async () => {
    const ada = await signupCookie('ada@example.com');
    await upload(ada, [SHIPPED]);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(generate).mockRejectedValue(new Error('boom detail'));

    const res = await chat(ada, { question });

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { message: 'Internal server error' } });
  });
});

describe('POST /chat rate limit', () => {
  it('limits each user separately', async () => {
    const ada = await signupCookie('ada@example.com');
    const bob = await signupCookie('bob@example.com');
    for (let i = 0; i < CHAT_RATE_LIMIT; i++)
      expect((await chat(ada, { question })).status).toBe(200);
    vi.mocked(embedTexts).mockClear();

    const res = await chat(ada, { question });

    expect(res.status).toBe(429);
    expect(res.body.error.message).toMatch(/Too many/);
    expect(embedTexts).not.toHaveBeenCalled();
    expect((await chat(bob, { question })).status).toBe(200);
  });
});
