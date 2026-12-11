'use client';

import { useRouter } from 'next/navigation';

export function LogoutButton() {
  const router = useRouter();

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    router.replace('/login');
    router.refresh();
  }

  return (
    <button
      type="button"
      onClick={logout}
      className="rounded-2xl border-2 border-forest px-4 py-1.5 font-bold transition hover:bg-sun"
    >
      Log out
    </button>
  );
}
