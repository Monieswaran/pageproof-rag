import type { Metadata } from 'next';
import { Andika } from 'next/font/google';
import type { ReactNode } from 'react';
import './globals.css';

// Self-hosted at build time by next/font: no request to Google from the browser.
const andika = Andika({
  subsets: ['latin'],
  weight: ['400', '700'],
  variable: '--font-andika',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'ViralLens — Chat With Your Documents',
  description: 'Upload documents and ask questions grounded in their content.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={andika.variable}>
      <body className="min-h-screen font-sans antialiased">{children}</body>
    </html>
  );
}
