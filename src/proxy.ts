import { NextResponse, type NextRequest } from 'next/server';
import { ALLOWED_ORIGINS } from '@/config';

function corsHeaders(origin: string | null): Record<string, string> {
  const allowed = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
  };
}

export function proxy(request: NextRequest) {
  const origin = request.headers.get('origin');
  const headers = corsHeaders(origin);

  // Preflight — browsers send this before any "non-simple" request
  // (which includes basically every call here, since almost every
  // route requires an Authorization header). No route handler exports
  // an OPTIONS method, so this has to be answered directly here.
  if (request.method === 'OPTIONS') {
    return new NextResponse(null, { status: 204, headers });
  }

  // For every other request, let it reach its actual route handler,
  // but attach the CORS headers to the eventual response — setting
  // headers on a NextResponse.next() result propagates them through
  // to whatever the matched route handler ultimately returns.
  const response = NextResponse.next();
  Object.entries(headers).forEach(([key, value]) => response.headers.set(key, value));
  return response;
}

export const config = {
  matcher: '/:path*',
};
