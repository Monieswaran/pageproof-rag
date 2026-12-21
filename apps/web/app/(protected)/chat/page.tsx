import type { Metadata } from 'next';
import { ChatPanel } from './chat-panel';

export const metadata: Metadata = { title: 'Chat — PageProof' };

export default function ChatPage() {
  return (
    <>
      <h1 className="text-4xl leading-tight font-bold tracking-[-0.02em]">
        Chat
      </h1>
      <p className="mt-2 text-lg text-forest/75">
        Ask questions and get answers with their sources.
      </p>
      <ChatPanel />
    </>
  );
}
