import bcrypt from 'bcryptjs';
import { SignJWT, jwtVerify } from 'jose';
import { HttpError } from '../../errors.js';
import { findUserByEmail, insertUser, type User } from './auth.repository.js';

// Fail fast at startup, like db.ts does for DATABASE_URL.
const secretText = process.env.JWT_SECRET;
if (!secretText || secretText.length < 32)
  throw new Error('JWT_SECRET must be set and at least 32 characters');
const secret = new TextEncoder().encode(secretText);

export const tokenTtlSeconds = Number(
  process.env.JWT_EXPIRES_IN_SECONDS ?? 3600,
);
if (!Number.isInteger(tokenTtlSeconds) || tokenTtlSeconds <= 0)
  throw new Error('JWT_EXPIRES_IN_SECONDS must be a positive integer');

export const SESSION_COOKIE = 'session';

const BCRYPT_COST = 12;
// Checked against when the email is unknown, so login costs one bcrypt either way
// and response time does not reveal which emails are registered.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_COST);

const UNIQUE_VIOLATION = '23505';

export async function signup(email: string, password: string): Promise<User> {
  const hash = await bcrypt.hash(password, BCRYPT_COST);
  try {
    return await insertUser(email, hash);
  } catch (err) {
    // Rely on the UNIQUE constraint, not a pre-check, so concurrent signups cannot race.
    if ((err as { code?: string }).code === UNIQUE_VIOLATION)
      throw new HttpError(409, 'Email already registered');
    throw err;
  }
}

export async function login(email: string, password: string): Promise<User> {
  const user = await findUserByEmail(email);
  const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) throw new HttpError(401, 'Invalid email or password');
  return { id: user.id, email: user.email };
}

export const signToken = (userId: string) =>
  new SignJWT()
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${tokenTtlSeconds}s`)
    .sign(secret);

/** The user id from a valid token, or null for a missing, expired or forged one. */
export async function verifyToken(
  token: string | undefined,
): Promise<string | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ['HS256'],
      requiredClaims: ['sub', 'exp'],
    });
    return payload.sub ?? null;
  } catch {
    return null;
  }
}
