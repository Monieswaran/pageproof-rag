import { createHash } from 'node:crypto';
import { HttpError } from '../../errors.js';
import { insertDocument } from './documents.repository.js';

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

const PDF_SIGNATURE = Buffer.from('%PDF-');

/** The filename arrives URI-encoded in a header, since headers cannot carry most non-Latin-1 text. */
export function parseFilename(header: string | undefined): string {
  let filename: string;
  try {
    filename = decodeURIComponent(header ?? '').trim();
  } catch {
    throw new HttpError(400, 'Invalid filename');
  }
  if (!filename) throw new HttpError(400, 'Filename is required');
  if (filename.length > 255) throw new HttpError(400, 'Filename is too long');
  if (!/\.pdf$/i.test(filename))
    throw new HttpError(400, 'Only .pdf files can be uploaded');
  return filename;
}

export async function uploadDocument(
  userId: string,
  filename: string,
  data: Buffer,
) {
  if (data.length === 0) throw new HttpError(400, 'The file is empty');
  // The extension and Content-Type come from the client; the bytes are the real test.
  if (!data.subarray(0, PDF_SIGNATURE.length).equals(PDF_SIGNATURE))
    throw new HttpError(400, 'The file is not a valid PDF');

  return insertDocument(userId, {
    title: filename.replace(/\.pdf$/i, '') || filename,
    filename,
    sha256: createHash('sha256').update(data).digest('hex'),
    data,
  });
}
