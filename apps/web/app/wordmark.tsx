import Link from 'next/link';

/** The ViralLens mark: a page with a lens resting on its corner. */
export function Wordmark({ href = '/' }: { href?: string }) {
  return (
    <Link
      href={href}
      className="inline-flex items-center gap-2.5 text-lg font-bold tracking-[-0.01em] text-forest"
    >
      <svg
        aria-hidden="true"
        width="22"
        height="22"
        viewBox="0 0 22 22"
        fill="none"
      >
        <rect
          x="1"
          y="1"
          width="13"
          height="17"
          stroke="currentColor"
          strokeWidth="2"
        />
        <path d="M4 5.5h7M4 9h4.5" stroke="currentColor" strokeWidth="1.5" />
        <circle
          cx="15"
          cy="15"
          r="5.5"
          fill="var(--color-paper)"
          stroke="var(--color-teal)"
          strokeWidth="2"
        />
      </svg>
      ViralLens
    </Link>
  );
}
