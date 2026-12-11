import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Documents — ViralLens' };

export default function DocumentsPage() {
  return (
    <section className="rounded-[2rem] border-2 border-forest bg-white p-8">
      <h1 className="text-3xl font-bold">Your documents</h1>
      <p className="mt-3 text-forest/80">
        Document upload arrives in a later task.
      </p>
    </section>
  );
}
