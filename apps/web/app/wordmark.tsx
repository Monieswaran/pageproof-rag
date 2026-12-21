import Link from 'next/link';

/** The PageProof wordmark: the name as text, no graphic mark. */
export function Wordmark({ href = '/' }: { href?: string }) {
  return (
    <Link
      href={href}
      className="text-lg font-bold tracking-[-0.01em] text-forest"
    >
      PageProof
    </Link>
  );
}
