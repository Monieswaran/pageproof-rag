import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../../errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { search } from './retrieval.service.js';

export const MAX_QUERY_LENGTH = 1000;

const searchSchema = z.object(
  {
    query: z
      .string({ error: 'Query is required' })
      .trim()
      .min(1, 'Query is required')
      .max(MAX_QUERY_LENGTH, 'Query is too long')
      // Postgres text cannot hold NUL
      .refine((q) => !q.includes('\0'), 'Query has invalid characters'),
  },
  { error: 'Query is required' },
);

export const searchRouter = Router();
searchRouter.use(requireAuth);

searchRouter.post('/', async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Not authenticated');
  const { query } = searchSchema.parse(req.body);
  res.json(await search(req.user.id, query));
});
