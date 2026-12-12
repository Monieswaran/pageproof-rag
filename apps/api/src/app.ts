import cookieParser from 'cookie-parser';
import express from 'express';
import { pool } from './db.js';
import { errorHandler } from './errors.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { chatRouter } from './modules/chat/chat.routes.js';
import { documentsRouter } from './modules/documents/documents.routes.js';
import { searchRouter } from './modules/retrieval/retrieval.routes.js';

export const app = express();
app.disable('x-powered-by');
app.use(express.json());
app.use(cookieParser());

app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: 'ok' });
  } catch {
    res.status(503).json({ status: 'degraded', db: 'unreachable' });
  }
});

app.use('/auth', authRouter);
app.use('/documents', documentsRouter);
app.use('/search', searchRouter);
app.use('/chat', chatRouter);

app.use(errorHandler);
