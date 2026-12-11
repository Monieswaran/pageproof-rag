'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type SubmitEvent } from 'react';

const copy = {
  login: {
    title: 'Welcome back',
    submit: 'Log in',
    pending: 'Logging in…',
    switchText: 'New here?',
    switchLink: { href: '/signup', label: 'Create an account' },
  },
  signup: {
    title: 'Create your account',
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
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-5 py-16">
      <section className="rounded-[2rem] border-2 border-forest bg-white p-8 shadow-[6px_6px_0_0_var(--color-forest)]">
        <Link
          href="/"
          className="inline-block rounded-full bg-forest px-4 py-1 text-sm font-bold tracking-wide text-sun"
        >
          ViralLens
        </Link>
        <h1 className="mt-6 text-3xl font-bold">{text.title}</h1>

        <form onSubmit={onSubmit} className="mt-6 flex flex-col gap-4">
          <label className="flex flex-col gap-1 font-bold">
            Email
            <input
              name="email"
              type="email"
              required
              autoComplete="email"
              className="rounded-2xl border-2 border-forest/30 bg-paper px-4 py-3 font-normal focus:border-teal"
            />
          </label>
          <label className="flex flex-col gap-1 font-bold">
            Password
            <input
              name="password"
              type="password"
              required
              minLength={mode === 'signup' ? 8 : undefined}
              autoComplete={
                mode === 'signup' ? 'new-password' : 'current-password'
              }
              aria-describedby={mode === 'signup' ? 'password-hint' : undefined}
              className="rounded-2xl border-2 border-forest/30 bg-paper px-4 py-3 font-normal focus:border-teal"
            />
            {mode === 'signup' && (
              <span
                id="password-hint"
                className="text-sm font-normal text-forest/70"
              >
                At least 8 characters.
              </span>
            )}
          </label>

          <p role="alert" className="min-h-6 text-sm font-bold text-red-700">
            {error}
          </p>

          <button
            type="submit"
            disabled={pending}
            className="rounded-2xl bg-forest px-5 py-3 font-bold text-sun transition hover:bg-teal disabled:opacity-60"
          >
            {pending ? text.pending : text.submit}
          </button>
        </form>

        <p className="mt-6 text-sm">
          {text.switchText}{' '}
          <Link
            href={text.switchLink.href}
            className="font-bold text-teal underline"
          >
            {text.switchLink.label}
          </Link>
        </p>
      </section>
    </main>
  );
}
