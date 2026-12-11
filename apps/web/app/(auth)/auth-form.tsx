'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type SubmitEvent } from 'react';
import { Wordmark } from '../wordmark';

const copy = {
  login: {
    title: 'Welcome back',
    lead: 'Log in to your document library.',
    submit: 'Log in',
    pending: 'Logging in…',
    switchText: 'New here?',
    switchLink: { href: '/signup', label: 'Create an account' },
  },
  signup: {
    title: 'Create your account',
    lead: 'Start a library you can ask questions of.',
    submit: 'Sign up',
    pending: 'Creating account…',
    switchText: 'Already have an account?',
    switchLink: { href: '/login', label: 'Log in' },
  },
} as const;

export function AuthForm({ mode }: { mode: 'login' | 'signup' }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const text = copy[mode];

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setPending(true);
    const form = new FormData(event.currentTarget);
    try {
      const res = await fetch(`/api/auth/${mode}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: form.get('email'),
          password: form.get('password'),
        }),
      });
      if (res.ok) {
        router.replace('/documents');
        router.refresh();
        return;
      }
      const body = (await res.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      setError(body?.error?.message ?? 'Something went wrong. Try again.');
    } catch {
      setError('Could not reach the server. Try again.');
    }
    setPending(false);
  }

  return (
    <div className="graph-paper min-h-screen">
      <header className="mx-auto flex h-16 max-w-6xl items-center px-6">
        <Wordmark />
      </header>

      <main className="mx-auto max-w-[27rem] px-6 pt-8 pb-20 sm:pt-16">
        <section className="glass border border-forest/25 p-8 shadow-glass">
          <h1 className="text-3xl leading-tight font-bold tracking-[-0.015em]">
            {text.title}
          </h1>
          <p className="mt-2 text-forest/75">{text.lead}</p>

          <form onSubmit={onSubmit} className="mt-7 flex flex-col gap-5">
            <label className="flex flex-col gap-1.5 text-sm font-bold">
              Email
              <input
                name="email"
                type="email"
                required
                autoComplete="email"
                className="rounded-control border border-forest bg-white px-3.5 py-2.5 text-base font-normal"
              />
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-bold">
              Password
              <input
                name="password"
                type="password"
                required
                minLength={mode === 'signup' ? 8 : undefined}
                autoComplete={
                  mode === 'signup' ? 'new-password' : 'current-password'
                }
                aria-describedby={
                  mode === 'signup' ? 'password-hint' : undefined
                }
                className="rounded-control border border-forest bg-white px-3.5 py-2.5 text-base font-normal"
              />
              {mode === 'signup' && (
                <span id="password-hint" className="font-normal text-forest/75">
                  At least 8 characters.
                </span>
              )}
            </label>

            <p
              role="alert"
              className={
                error
                  ? 'border-l-2 border-red-700 pl-3 text-sm font-bold text-red-800'
                  : 'sr-only'
              }
            >
              {error}
            </p>

            <button
              type="submit"
              disabled={pending}
              className="mt-1 rounded-control bg-forest px-5 py-3 font-bold text-white hover:bg-teal disabled:opacity-60"
            >
              {pending ? text.pending : text.submit}
            </button>
          </form>
        </section>

        <p className="mt-6 text-sm">
          {text.switchText}{' '}
          <Link
            href={text.switchLink.href}
            className="font-bold text-teal underline underline-offset-2"
          >
            {text.switchLink.label}
          </Link>
        </p>
      </main>
    </div>
  );
}
