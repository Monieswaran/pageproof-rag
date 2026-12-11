import { cookies } from 'next/headers';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { LogoutButton } from './logout-button';

const apiUrl = process.env.API_URL ?? 'http://localhost:4000';

// proxy.ts only checks that a cookie exists; this asks the API to verify it.
async function currentUser(): Promise<{ email: string } | null> {
  const session = (await cookies()).get('session');
  if (!session) return null;
  const res = await fetch(`${apiUrl}/auth/me`, {
    headers: { cookie: `session=${session.value}` },
    cache: 'no-store',
  });
  if (!res.ok) return null;
  return ((await res.json()) as { user: { email: string } }).user;
}

export default async function ProtectedLayout({
  children,
}: {
  children: ReactNode;
}) {
  const user = await currentUser();
  if (!user) redirect('/login');

  return (
    <div className="mx-auto flex min-h-screen max-w-5xl flex-col px-5 py-6 sm:px-8">
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-[2rem] border-2 border-forest bg-white px-6 py-3">
        <nav className="flex items-center gap-4 font-bold">
          <span className="rounded-full bg-forest px-4 py-1 text-sm tracking-wide text-sun">
            ViralLens
          </span>
          <Link href="/documents" className="text-teal hover:underline">
            Documents
          </Link>
          <Link href="/chat" className="text-teal hover:underline">
            Chat
          </Link>
        </nav>
        <div className="flex items-center gap-3 text-sm">
          <span className="text-forest/80">{user.email}</span>
          <LogoutButton />
        </div>
      </header>
      <main className="flex-1 py-8">{children}</main>
    </div>
  );
}
