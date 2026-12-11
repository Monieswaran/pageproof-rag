import type { Metadata } from 'next';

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

      <section className="mt-8 border border-forest/25 bg-white px-8 py-12">
        <h2 className="text-xl font-bold">No documents yet</h2>
        <p className="mt-2 max-w-[56ch] leading-relaxed text-forest/75">
          Uploading is not available yet. It arrives in the next release, and
          your files will be listed here with their versions.
        </p>
      </section>
    </>
  );
}
