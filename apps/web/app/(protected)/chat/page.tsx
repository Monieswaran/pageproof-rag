import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Chat — ViralLens' };

export default function ChatPage() {
  return (
    <section className="rounded-[2rem] border-2 border-forest bg-white p-8">
      <h1 className="text-3xl font-bold">Chat</h1>
      <p className="mt-3 text-forest/80">
        Chatting with your documents arrives in a later task.
      </p>
    </section>
  );
}
