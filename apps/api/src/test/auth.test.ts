import bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import express from 'express';
import { SignJWT } from 'jose';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../app.js';
import { pool } from '../db.js';
import { errorHandler } from '../errors.js';
import { requireAuth } from '../middleware/require-auth.js';

afterAll(() => pool.end());
beforeEach(() => pool.query('TRUNCATE users CASCADE'));

const PASSWORD = 'correct horse battery';
const secret = new TextEncoder().encode(process.env.JWT_SECRET);

const signup = (email: string, password = PASSWORD) =>
  request(app).post('/auth/signup').send({ email, password });
const login = (email: string, password = PASSWORD) =>
  request(app).post('/auth/login').send({ email, password });

/** The `session=...` pair from a response, ready to send back as a Cookie header. */
function sessionCookie(res: request.Response): string {
  const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  const session = cookies.find((c) => c.startsWith('session='));
  if (!session) throw new Error('No session cookie set');
  return session.slice(0, session.indexOf(';'));
}

const me = (cookie?: string) => {
  const req = request(app).get('/auth/me');
  return cookie ? req.set('Cookie', cookie) : req;
};

describe('signup', () => {
  it('creates the user, sets a secure session cookie and stores only a bcrypt hash', async () => {
    const res = await signup('Ada@Example.com ');
    expect(res.status).toBe(201);
    expect(res.body.user).toEqual({
      id: expect.any(String),
      email: 'ada@example.com',
    });

    const cookie = ([] as string[])
      .concat(res.headers['set-cookie'] ?? [])
      .join(';');
    expect(cookie).toMatch(/session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).not.toMatch(/Secure/i); // COOKIE_SECURE unset in tests

    const { rows } = await pool.query('SELECT email, password_hash FROM users');
    expect(rows).toHaveLength(1);
    expect(rows[0].email).toBe('ada@example.com');
    expect(rows[0].password_hash).not.toContain(PASSWORD);
    expect(await bcrypt.compare(PASSWORD, rows[0].password_hash)).toBe(true);
  });

  it('rejects a duplicate email, whatever its case, with 409', async () => {
    await signup('ada@example.com');
    const res = await signup('ADA@example.com');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: { message: 'Email already registered' },
    });
  });

  it.each([
    ['an invalid email', { email: 'not-an-email', password: PASSWORD }],
    ['a 7-character password', { email: 'a@example.com', password: '1234567' }],
    [
      'a password over 72 bytes',
      { email: 'a@example.com', password: 'é'.repeat(37) }, // 74 bytes, 37 chars
    ],
    ['a missing body', undefined],
  ])('rejects %s with 400', async (_label, body) => {
    const res = await request(app).post('/auth/signup').send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toEqual(expect.any(String));
    expect(await pool.query('SELECT 1 FROM users')).toHaveProperty(
      'rowCount',
      0,
    );
  });
});

describe('login', () => {
  it('logs in with the right password, case-insensitive email', async () => {
    await signup('ada@example.com');
    const res = await login('ADA@example.com');
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('ada@example.com');
    expect((await me(sessionCookie(res))).status).toBe(200);
  });

  it('gives the same 401 for a wrong password and an unknown email', async () => {
    await signup('ada@example.com');
    const wrongPassword = await login('ada@example.com', 'wrong password');
    const unknownEmail = await login('nobody@example.com');
    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body).toEqual({
      error: { message: 'Invalid email or password' },
    });
    expect(unknownEmail.body).toEqual(wrongPassword.body);
    expect(wrongPassword.headers['set-cookie']).toBeUndefined();
  });

  // Own emails: the limiter keeps counting across tests in this file.
  it('rate-limits failed attempts per email with 429', async () => {
    await signup('carol@example.com');
    for (let i = 0; i < 5; i++)
      expect((await login('carol@example.com', 'wrong')).status).toBe(401);
    const blocked = await login('carol@example.com'); // even the right password
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.message).toMatch(/too many/i);

    // Another account is not affected, and successful logins do not count.
    await signup('dave@example.com');
    for (let i = 0; i < 6; i++)
      expect((await login('dave@example.com')).status).toBe(200);
  });
});

describe('/auth/me and logout', () => {
  it('returns the current user', async () => {
    const res = await signup('ada@example.com');
    const meRes = await me(sessionCookie(res));
    expect(meRes.status).toBe(200);
    expect(meRes.body.user).toEqual(res.body.user);
  });

  it('logout clears the cookie', async () => {
    const res = await request(app).post('/auth/logout');
    expect(res.status).toBe(204);
    const cleared = ([] as string[])
      .concat(res.headers['set-cookie'] ?? [])
      .join(';');
    expect(cleared).toMatch(/session=;/);
    expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970/);
  });

  it('rejects a token whose user was deleted', async () => {
    const res = await signup('ada@example.com');
    await pool.query('DELETE FROM users');
    expect((await me(sessionCookie(res))).status).toBe(401);
  });

  it('rejects missing, expired, tampered, unsigned and foreign tokens', async () => {
    const res = await signup('ada@example.com');
    const userId: string = res.body.user.id;
    const valid = sessionCookie(res).slice('session='.length);
    const [header, payload, signature] = valid.split('.');

    const expired = await new SignJWT()
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setIssuedAt(Math.floor(Date.now() / 1000) - 7200)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 3600)
      .sign(secret);
    const otherSecret = await new SignJWT()
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode('x'.repeat(40)));
    const forgedPayload = Buffer.from(
      JSON.stringify({ sub: userId, exp: 9999999999 }),
    ).toString('base64url');
    const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${forgedPayload}.`;
    const tampered = `${header}.${forgedPayload}.${signature}`;

    expect((await me()).status).toBe(401);
    for (const token of [
      expired,
      otherSecret,
      unsigned,
      tampered,
      `${header}.${payload}`,
      'garbage',
    ]) {
      const r = await me(`session=${token}`);
      expect(r.status).toBe(401);
      expect(r.body).toEqual({ error: { message: 'Not authenticated' } });
    }
  });
});

describe('requireAuth', () => {
  const probe = express()
    .use(cookieParser())
    .get('/whoami', requireAuth, (req, res) => {
      res.json(req.user);
    })
    .use(errorHandler);

  it('sets req.user from a valid session cookie', async () => {
    const res = await signup('ada@example.com');
    const who = await request(probe)
      .get('/whoami')
      .set('Cookie', sessionCookie(res));
    expect(who.status).toBe(200);
    expect(who.body).toEqual({ id: res.body.user.id });
  });

  it('returns 401 without one', async () => {
    expect((await request(probe).get('/whoami')).status).toBe(401);
  });
});

describe('error handler', () => {
  it('turns malformed JSON into a 400 without echoing the input', async () => {
    const res = await request(app)
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email": "secret-input"');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: { message: 'Malformed JSON body' } });
  });

  it('hides unexpected errors behind a generic 500', async () => {
    const boom = express()
      .get('/boom', () => {
        throw new Error('relation "secret_table" does not exist');
      })
      .use(errorHandler);
    const original = console.error;
    console.error = () => {};
    try {
      const res = await request(boom).get('/boom');
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: { message: 'Internal server error' } });
      expect(res.text).not.toContain('secret_table');
    } finally {
      console.error = original;
    }
  });
});
