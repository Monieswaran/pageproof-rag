'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';

// Keep in step with MAX_UPLOAD_BYTES in apps/api documents.service.ts
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

const POLL_MS = 3000;

type DocumentSummary = {
  id: string;
  title: string;
  filename: string;
  sizeBytes: number;
  status: 'processing' | 'ready' | 'failed';
  /** Why processing failed; null otherwise. */
  error: string | null;
  pageCount: number | null;
  createdAt: string;
};

type Library =
  | { state: 'loading' }
  | { state: 'error' }
  | { state: 'loaded'; documents: DocumentSummary[] };

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const dateFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

const statusLabel = {
  processing: 'Processing',
  ready: 'Processed',
  failed: 'Failed',
} as const;

/** Client-side checks so obvious mistakes never leave the browser; the API checks again. */
function checkFile(file: File): string | null {
  if (
    !/\.pdf$/i.test(file.name) ||
    (file.type && file.type !== 'application/pdf')
  )
    return `“${file.name}” is not a PDF. Only PDF files can be uploaded.`;
  if (file.size === 0) return `“${file.name}” is empty.`;
  if (file.size > MAX_UPLOAD_BYTES)
    return `“${file.name}” is ${formatSize(file.size)}. The limit is 20 MB.`;
  return null;
}

/** XHR rather than fetch: fetch cannot report upload progress. */
function uploadFile(
  file: File,
  onProgress: (fraction: number) => void,
): Promise<{
  status: number;
  message: string | null;
  document?: DocumentSummary;
}> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/documents');
    // The browser's own type (checked by the API); some systems report none for PDFs.
    xhr.setRequestHeader('Content-Type', file.type || 'application/pdf');
    xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name));
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status === 201) {
        const { document } = JSON.parse(xhr.responseText) as {
          document: DocumentSummary;
        };
        return resolve({ status: 201, message: null, document });
      }
      let message = 'Upload failed. Try again.';
      try {
        message =
          (JSON.parse(xhr.responseText) as { error?: { message?: string } })
            .error?.message ?? message;
      } catch {}
      resolve({ status: xhr.status, message });
    };
    xhr.onerror = () =>
      resolve({ status: 0, message: 'Could not reach the server. Try again.' });
    xhr.send(file);
  });
}

export function DocumentLibrary() {
  const router = useRouter();
  const [library, setLibrary] = useState<Library>({ state: 'loading' });
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteNotice, setDeleteNotice] = useState('');
  // A poll sent before a delete can answer after it: never show these again
  const deletedIds = useRef(new Set<string>());
  const headingRef = useRef<HTMLHeadingElement>(null);

  async function load() {
    try {
      const res = await fetch('/api/documents', { cache: 'no-store' });
      if (res.status === 401) return router.replace('/login');
      if (!res.ok) throw new Error(String(res.status));
      const { documents } = (await res.json()) as {
        documents: DocumentSummary[];
      };
      setLibrary({
        state: 'loaded',
        documents: documents.filter((d) => !deletedIds.current.has(d.id)),
      });
    } catch {
      setLibrary({ state: 'error' });
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once on mount; later loads follow uploads
  }, []);

  // Indexing runs in the background: refresh while any document is still processing
  const processing =
    library.state === 'loaded' &&
    library.documents.some((d) => d.status === 'processing');
  useEffect(() => {
    if (!processing) return;
    const timer = setTimeout(() => void load(), POLL_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-armed by each new library state
  }, [library]);

  async function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = ''; // so picking the same file again still fires change
    if (!file) return;
    setNotice('');
    setDeleteNotice('');
    setDeleteError(null);
    const invalid = checkFile(file);
    setError(invalid);
    if (invalid) return;

    setProgress(0);
    const { status, message, document } = await uploadFile(file, setProgress);
    setProgress(null);
    if (status === 401) return router.replace('/login');
    if (message) return setError(message);
    // The file is stored either way; failed means its text could not be extracted.
    if (document?.status === 'failed')
      setError(
        `“${file.name}” was uploaded but could not be processed. ${document.error ?? ''}`.trim(),
      );
    else
      setNotice(
        `“${file.name}” uploaded. It is being indexed and can be searched once it shows Processed.`,
      );
    await load();
  }

  async function onDelete({ id, filename }: DocumentSummary) {
    if (
      !window.confirm(
        `Permanently delete “${filename}”? This cannot be undone.`,
      )
    )
      return;
    setDeletingId(id);
    setDeleteError(null);
    setDeleteNotice('');
    setNotice('');
    setError(null);
    const res = await fetch(`/api/documents/${id}`, { method: 'DELETE' }).catch(
      () => null,
    );
    setDeletingId(null);
    if (res?.status === 401) return router.replace('/login');
    // 404: already deleted, for example in another tab
    if (!res?.ok && res?.status !== 404)
      return setDeleteError(`“${filename}” could not be deleted. Try again.`);
    deletedIds.current.add(id);
    setLibrary((current) =>
      current.state === 'loaded'
        ? {
            state: 'loaded',
            documents: current.documents.filter((d) => d.id !== id),
          }
        : current,
    );
    setDeleteNotice(`“${filename}” was deleted.`);
    // The row and its focused button are gone
    headingRef.current?.focus();
  }

  const uploading = progress !== null;
  const percent = Math.round((progress ?? 0) * 100);

  return (
    <>
      <section
        aria-labelledby="upload-heading"
        className="mt-8 border border-forest/25 bg-white p-6 sm:p-8"
      >
        <h2 id="upload-heading" className="text-xl font-bold">
          Upload a PDF
        </h2>
        <p id="upload-hint" className="mt-1 text-forest/75">
          PDF files only, up to 20 MB.
        </p>

        <div className="mt-5 flex flex-wrap items-center gap-4">
          <input
            ref={inputRef}
            id="pdf-upload"
            type="file"
            accept=".pdf,application/pdf"
            onChange={onFileChange}
            disabled={uploading}
            tabIndex={-1}
            className="sr-only"
          />
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            aria-describedby="upload-hint"
            className="rounded-control bg-forest px-5 py-3 font-bold text-white hover:bg-teal disabled:opacity-60"
          >
            {uploading ? 'Uploading…' : 'Choose PDF'}
          </button>

          {uploading && (
            <div className="flex min-w-48 flex-1 items-center gap-3">
              <progress
                value={percent}
                max={100}
                aria-label="Upload progress"
                className="h-2 w-full max-w-sm appearance-none overflow-hidden [&::-moz-progress-bar]:bg-teal [&::-webkit-progress-bar]:bg-forest/10 [&::-webkit-progress-value]:bg-teal"
              />
              <span className="text-sm tabular-nums text-forest/75">
                {percent < 100 ? `${percent}%` : 'Processing…'}
              </span>
            </div>
          )}
        </div>

        <p
          role="alert"
          className={
            error
              ? 'mt-4 border-l-2 border-red-700 pl-3 text-sm font-bold text-red-800'
              : 'sr-only'
          }
        >
          {error}
        </p>
        <p
          aria-live="polite"
          className={
            notice
              ? 'mt-4 border-l-2 border-teal pl-3 text-sm font-bold'
              : 'sr-only'
          }
        >
          {notice}
        </p>
      </section>

      <section aria-labelledby="library-heading" className="mt-10">
        <h2
          ref={headingRef}
          id="library-heading"
          tabIndex={-1}
          className="text-2xl font-bold"
        >
          Your library
        </h2>
        <p
          role="alert"
          className={
            deleteError
              ? 'mt-4 border-l-2 border-red-700 pl-3 text-sm font-bold text-red-800'
              : 'sr-only'
          }
        >
          {deleteError}
        </p>
        <p
          aria-live="polite"
          className={
            deleteNotice
              ? 'mt-4 border-l-2 border-teal pl-3 text-sm font-bold'
              : 'sr-only'
          }
        >
          {deleteNotice}
        </p>
        <LibraryBody
          library={library}
          onRetry={load}
          deletingId={deletingId}
          onDelete={onDelete}
        />
      </section>
    </>
  );
}

function LibraryBody({
  library,
  onRetry,
  deletingId,
  onDelete,
}: {
  library: Library;
  onRetry: () => void;
  deletingId: string | null;
  onDelete: (doc: DocumentSummary) => void;
}) {
  if (library.state === 'loading')
    return (
      <p role="status" className="mt-4 text-forest/75">
        Loading your documents…
      </p>
    );

  if (library.state === 'error')
    return (
      <div className="mt-4 border border-forest/25 bg-white px-6 py-8">
        <p role="alert" className="font-bold text-red-800">
          Your documents could not be loaded.
        </p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-4 rounded-control border border-forest px-3 py-1.5 font-bold hover:bg-paper"
        >
          Try again
        </button>
      </div>
    );

  if (library.documents.length === 0)
    return (
      <div className="mt-4 border border-forest/25 bg-white px-8 py-12">
        <h3 className="text-xl font-bold">No documents yet</h3>
        <p className="mt-2 max-w-[56ch] leading-relaxed text-forest/75">
          Upload a PDF above and it will be listed here.
        </p>
      </div>
    );

  return (
    <ul className="mt-4 divide-y divide-forest/15 border border-forest/25 bg-white">
      {library.documents.map((doc) => (
        <li
          key={doc.id}
          className="flex flex-col gap-1 px-6 py-4 sm:flex-row sm:items-center sm:gap-6"
        >
          <span className="min-w-0 flex-1 wrap-break-word">
            <span className="font-bold">{doc.filename}</span>
            {doc.status === 'failed' && doc.error && (
              <span className="mt-0.5 block text-sm text-red-800">
                {doc.error}
              </span>
            )}
          </span>
          {doc.pageCount !== null && (
            <span className="text-sm text-forest/75 tabular-nums">
              {doc.pageCount} {doc.pageCount === 1 ? 'page' : 'pages'}
            </span>
          )}
          <span className="text-sm text-forest/75 tabular-nums">
            {formatSize(doc.sizeBytes)}
          </span>
          <time
            dateTime={doc.createdAt}
            className="text-sm text-forest/75 tabular-nums"
          >
            {dateFormat.format(new Date(doc.createdAt))}
          </time>
          <span
            className={`text-sm font-bold ${doc.status === 'failed' ? 'text-red-800' : 'text-teal'}`}
          >
            {statusLabel[doc.status]}
          </span>
          <button
            type="button"
            onClick={() => onDelete(doc)}
            disabled={deletingId !== null}
            aria-label={`Delete ${doc.filename}`}
            className="self-start rounded-control border border-red-700 px-3 py-1.5 text-sm font-bold text-red-800 hover:bg-red-50 disabled:opacity-60 sm:self-auto"
          >
            {deletingId === doc.id ? 'Deleting…' : 'Delete'}
          </button>
        </li>
      ))}
    </ul>
  );
}
