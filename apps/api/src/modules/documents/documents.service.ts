import { createHash } from 'node:crypto';
import { HttpError } from '../../errors.js';
import {
  insertDocument,
  markVersionFailed,
  saveVersionPages,
  type DocumentSummary,
} from './documents.repository.js';
import { enqueueIndexing } from '../indexing/indexing.service.js';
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
 * Extracts page text inside the request, so a damaged or textless PDF fails at
 * once: 'failed' with a reason the user can read and no pages at all.
 * A parsed version stays 'processing' and is queued for indexing (chunks and
 * embeddings), which sets 'ready' or 'failed' later.
 */
// shortcut: a crash mid-parse leaves the version 'processing' with no pages, and
// nothing resumes it (resumePendingIndexing only picks up parsed versions).
async function processVersion(
  userId: string,
  versionId: string,
  data: Buffer,
  document: DocumentSummary,
): Promise<DocumentSummary> {
  try {
    const { pages, tables } = await extractPdfPages(data);
    await saveVersionPages(userId, versionId, pages, tables);
    enqueueIndexing(userId, versionId);
    return {
      ...document,
      status: 'processing',
      error: null,
      pageCount: pages.length,
    };
  } catch (err) {
    // Code only: a database error's detail can quote the row, i.e. document text
    if (!(err instanceof PdfTextError))
      console.error(
        `PDF processing failed for version ${versionId}: ${
          err && typeof err === 'object' && 'code' in err
            ? `db_${String(err.code)}`
            : 'unexpected'
        }`,
      );
    const error =
      err instanceof PdfTextError
        ? err.message
        : 'The PDF could not be processed';
    await markVersionFailed(userId, versionId, error);
    return { ...document, status: 'failed', error };
  }
}
