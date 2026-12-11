import type { RequestHandler } from 'express';
import { HttpError } from '../errors.js';
import { SESSION_COOKIE, verifyToken } from '../modules/auth/auth.service.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Express's own extension point for req.user
  namespace Express {
    interface Request {
      /** Set by requireAuth. */
      user?: { id: string };
    }
  }
}

/** Every user-data route uses this, then filters its queries by req.user.id. */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const userId = await verifyToken(
    (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE],
  );
  if (!userId) throw new HttpError(401, 'Not authenticated');
  req.user = { id: userId };
  next();
};
