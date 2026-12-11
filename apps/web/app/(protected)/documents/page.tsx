import type { Metadata } from 'next';
import { DocumentLibrary } from './document-library';

export const metadata: Metadata = { title: 'Documents — ViralLens' };

export default function DocumentsPage() {
  return (
    <>
      <h1 className="text-4xl leading-tight font-bold tracking-[-0.02em]">
        Documents
      </h1>
      <p className="mt-2 text-lg text-forest/75">
        The files you can ask questions about.
      </p>

      <DocumentLibrary />
    </>
  );
}
