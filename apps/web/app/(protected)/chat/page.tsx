import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Chat — ViralLens' };

export default function ChatPage() {
  return (
    <>
      <h1 className="text-4xl leading-tight font-bold tracking-[-0.02em]">
        Chat
      </h1>
      <p className="mt-2 text-lg text-forest/75">
        Ask questions and get answers with their sources.
      </p>

      <section className="mt-8 border border-forest/25 bg-white px-8 py-12">
        <h2 className="text-xl font-bold">Nothing to ask about yet</h2>
        <p className="mt-2 max-w-[56ch] leading-relaxed text-forest/75">
          Chat opens once you have documents in your library. Both arrive in a
          later release.
        </p>
      </section>
    </>
  );
}
