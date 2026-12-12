import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../../errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { search } from './retrieval.service.js';

export const MAX_QUERY_LENGTH = 1000;

/** A request body holding one piece of text to search for, under `field`. */
export function queryBody<F extends string>(field: F, label: string) {
  const text = z
    .string({ error: `${label} is required` })
    .trim()
    .min(1, `${label} is required`)
    .max(MAX_QUERY_LENGTH, `${label} is too long`)
    // Postgres text cannot hold NUL
    .refine((q) => !q.includes('\0'), `${label} has invalid characters`);
  return z.object({ [field]: text } as Record<F, typeof text>, {
    error: `${label} is required`,
  });
}

const searchSchema = queryBody('query', 'Query');

export const searchRouter = Router();
searchRouter.use(requireAuth);

searchRouter.post('/', async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Not authenticated');
  const { query } = searchSchema.parse(req.body);
  res.json(await search(req.user.id, query));
});
