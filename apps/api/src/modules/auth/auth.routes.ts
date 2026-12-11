import { Router, type CookieOptions, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { HttpError } from '../../errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { findUserById } from './auth.repository.js';
import { loginSchema, signupSchema } from './auth.schemas.js';
import {
  SESSION_COOKIE,
  login,
  signToken,
  signup,
  tokenTtlSeconds,
} from './auth.service.js';

const cookieOptions: CookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  // Explicit flag: the Docker stack runs NODE_ENV=production over plain http://localhost
  secure: process.env.COOKIE_SECURE === 'true',
  path: '/',
};

async function startSession(res: Response, userId: string) {
  res.cookie(SESSION_COOKIE, await signToken(userId), {
    ...cookieOptions,
    maxAge: tokenTtlSeconds * 1000,
  });
}

// The API is only reachable through the Next.js /api rewrite, which passes the
// client's X-Forwarded-For through unchanged (spoofable) and adds no client IP.
// So limits are keyed on the target email, not on an IP we cannot trust.
// shortcut: no per-client-IP limit; add one keyed on req.ip with `trust proxy`
// once a reverse proxy that sets X-Forwarded-For sits in front of Next.
const maxAttempts = Number(process.env.AUTH_RATE_LIMIT_MAX ?? 10);
const limiterDefaults = {
  windowMs: 15 * 60 * 1000,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { message: 'Too many attempts, try again later' } },
  validate: { xForwardedForHeader: false },
} as const;

// Failed logins per email: stops password guessing against one account.
const loginLimiter = rateLimit({
  ...limiterDefaults,
  limit: maxAttempts,
  skipSuccessfulRequests: true,
  keyGenerator: (req) =>
    `login:${String(req.body?.email ?? '')
      .trim()
      .toLowerCase()}`,
});

// Signups overall: stops mass account creation.
const signupLimiter = rateLimit({
  ...limiterDefaults,
  limit: maxAttempts * 10,
  keyGenerator: () => 'signup',
});

export const authRouter = Router();

authRouter.post('/signup', signupLimiter, async (req, res) => {
  const { email, password } = signupSchema.parse(req.body);
  const user = await signup(email, password);
  await startSession(res, user.id);
  res.status(201).json({ user });
});

authRouter.post('/login', loginLimiter, async (req, res) => {
  const { email, password } = loginSchema.parse(req.body);
  const user = await login(email, password);
  await startSession(res, user.id);
  res.json({ user });
});

authRouter.post('/logout', (_req, res) => {
  res.clearCookie(SESSION_COOKIE, cookieOptions);
  res.status(204).end();
});

authRouter.get('/me', requireAuth, async (req, res) => {
  // The token can outlive its user, so /me also checks the database.
  const user = req.user && (await findUserById(req.user.id));
  if (!user) throw new HttpError(401, 'Not authenticated');
  res.json({ user });
});
