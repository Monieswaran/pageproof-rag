import { createHash } from 'node:crypto';
import { HttpError } from '../../errors.js';
import {
  insertDocument,
  markVersionFailed,
  saveVersionPages,
  type DocumentSummary,
} from './documents.repository.js';
import { extractPdfPages, PdfTextError } from './pdf-text.js';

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
): Promise<DocumentSummary> {
  if (data.length === 0) throw new HttpError(400, 'The file is empty');
  // The extension and Content-Type come from the client; the bytes are the real test.
  if (!data.subarray(0, PDF_SIGNATURE.length).equals(PDF_SIGNATURE))
    throw new HttpError(400, 'The file is not a valid PDF');

  // The original PDF is stored first, so it and its checksum survive a failed parse.
  const { versionId, ...document } = await insertDocument(userId, {
    title: filename.replace(/\.pdf$/i, '') || filename,
    filename,
    sha256: createHash('sha256').update(data).digest('hex'),
    data,
  });
  return processVersion(userId, versionId, data, document);
}

/**
 * Extracts page text and records the outcome: 'ready' with every page, or
 * 'failed' with a reason the user can read and no pages at all.
 */
// shortcut: runs inside the upload request; a crash mid-parse leaves the version
// 'processing' for good. Add a background job with retries once ingestion grows.
async function processVersion(
  userId: string,
  versionId: string,
  data: Buffer,
  document: DocumentSummary,
): Promise<DocumentSummary> {
  try {
    const { pages, tables } = await extractPdfPages(data);
    await saveVersionPages(userId, versionId, pages, tables);
    return {
      ...document,
      status: 'ready',
      error: null,
      pageCount: pages.length,
    };
  } catch (err) {
    if (!(err instanceof PdfTextError)) console.error(err);
    const error =
      err instanceof PdfTextError
        ? err.message
        : 'The PDF could not be processed';
    await markVersionFailed(userId, versionId, error);
    return { ...document, status: 'failed', error };
  }
}
