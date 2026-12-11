import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { Wordmark } from '../wordmark';
import { AppNav } from './app-nav';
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
    <div className="graph-paper-faint min-h-screen">
      <header className="glass sticky top-0 z-10 border-b border-forest/15">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-10 gap-y-2 px-6 py-3 sm:h-16 sm:flex-nowrap sm:py-0">
          <Wordmark href="/documents" />
          {/* Below sm the nav drops to its own row so nothing gets squeezed */}
          <div className="order-last w-full sm:order-none sm:w-auto">
            <AppNav />
          </div>
          <div className="ml-auto flex items-center gap-4 text-sm">
            <span className="hidden text-forest/75 md:inline">
              {user.email}
            </span>
            <LogoutButton />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-6 py-10 sm:py-12">{children}</main>
    </div>
  );
}
