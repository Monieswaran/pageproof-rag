import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { HttpError } from '../../errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { queryBody } from '../retrieval/retrieval.routes.js';
import { ask } from './chat.service.js';
import { GenerationError } from './gemini-chat.js';

/** Questions per user per window: each one spends embedding and model quota. */
export const CHAT_RATE_LIMIT = 20;

const chatSchema = queryBody('question', 'Question');

/** 504 if it was too slow, 503 if it may work later, 502 for a bad reply. */
function statusFor(code: string) {
  if (code === 'timeout') return 504;
  return /^(not_configured|network|http_(401|403|429|5\d\d))$/.test(code)
    ? 503
    : 502;
}

export const chatRouter = Router();
chatRouter.use(requireAuth);
chatRouter.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: CHAT_RATE_LIMIT,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: { message: 'Too many questions, try again later' } },
    validate: { xForwardedForHeader: false },
    // requireAuth has run, so the user is set
    keyGenerator: (req) => `chat:${req.user?.id}`,
  }),
);

chatRouter.post('/', async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Not authenticated');
  const { question } = chatSchema.parse(req.body);
  try {
    res.json(await ask(req.user.id, question));
  } catch (err) {
    if (!(err instanceof GenerationError)) throw err;
    console.error(`Answer generation failed: ${err.code}`);
    throw new HttpError(statusFor(err.code), err.message);
  }
});
