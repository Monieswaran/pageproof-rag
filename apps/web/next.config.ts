import path from 'node:path';
import type { NextConfig } from 'next';

// Server-only: the browser calls same-origin /api/*, and Next forwards it to the API.
const apiUrl = process.env.API_URL ?? 'http://localhost:4000';

const nextConfig: NextConfig = {
  output: 'standalone',
  // Monorepo: trace workspace deps from the repo root for the standalone build
  outputFileTracingRoot: path.join(import.meta.dirname, '../../'),
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiUrl}/:path*` }];
  },
};

export default nextConfig;
