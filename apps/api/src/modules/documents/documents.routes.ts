import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { HttpError } from '../../errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { deleteDocument, listDocuments } from './documents.repository.js';
import {
  MAX_UPLOAD_BYTES,
  parseFilename,
  uploadDocument,
} from './documents.service.js';

export const documentsRouter = Router();
documentsRouter.use(requireAuth);

/** requireAuth has run, so req.user is set; this narrows the type without `!`. */
function userId(req: Request): string {
  if (!req.user) throw new HttpError(401, 'Not authenticated');
  return req.user.id;
}

documentsRouter.get('/', async (req, res) => {
  res.json({ documents: await listDocuments(userId(req)) });
});

// The body is the raw PDF (no multipart, so no extra dependency); the filename
// comes in X-Filename. Only an application/pdf body is parsed into a Buffer.
documentsRouter.post(
  '/',
  express.raw({ type: 'application/pdf', limit: MAX_UPLOAD_BYTES }),
  async (req, res) => {
    if (!Buffer.isBuffer(req.body))
      throw new HttpError(415, 'Only PDF files can be uploaded');
    const filename = parseFilename(req.get('x-filename'));
    const document = await uploadDocument(userId(req), filename, req.body);
    res.status(201).json({ document });
  },
);

documentsRouter.delete('/:id', async (req, res) => {
  // One answer for a malformed, unknown or another user's id: existence never leaks
  const id = z.uuid().safeParse(req.params.id);
  if (!id.success || !(await deleteDocument(userId(req), id.data)))
    throw new HttpError(404, 'Document not found');
  res.status(204).end();
});
