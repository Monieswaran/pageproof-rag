import { NextResponse, type NextRequest } from 'next/server';

// Fast path only: no session cookie means no point rendering a protected page.
// The real check is (protected)/layout.tsx, which asks the API to verify the token.
export function proxy(request: NextRequest) {
  if (!request.cookies.has('session'))
    return NextResponse.redirect(new URL('/login', request.url));
}

export const config = {
  matcher: ['/documents/:path*', '/chat/:path*'],
};
