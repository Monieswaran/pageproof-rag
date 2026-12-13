import path from 'node:path';
import type { NextConfig } from 'next';

// Server-only: the browser calls same-origin /api/*, and Next forwards it to the API.
const apiUrl = process.env.API_URL ?? 'http://localhost:4000';

// Set only by docker-compose.override.yml: Docker Desktop on Windows does not pass
// file events into containers, so the dev server polls instead.
const pollIntervalMs = Number(process.env.NEXT_WATCH_POLL_MS) || undefined;

const nextConfig: NextConfig = {
  ...(pollIntervalMs ? { watchOptions: { pollIntervalMs } } : {}),
  output: 'standalone',
  // With proxy.ts present, Next buffers request bodies and cuts them at 10 MB by
  // default. PDF uploads go up to 20 MB; the API enforces the exact limit.
  // An answer can take 95 s (5 s embedding + 90 s model, in apps/api), and the
  // proxy gives up after 30 s without a response unless told otherwise.
  experimental: { proxyClientMaxBodySize: '21mb', proxyTimeout: 105_000 },
  // Monorepo: trace workspace deps from the repo root for the standalone build
  outputFileTracingRoot: path.join(import.meta.dirname, '../../'),
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiUrl}/:path*` }];
  },
};

export default nextConfig;
