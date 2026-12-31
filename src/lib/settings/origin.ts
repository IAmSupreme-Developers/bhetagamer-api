import { NextRequest } from 'next/server';

/** True when a browser request comes from a page this very server serves (Origin names the Host the request was sent to). */
export function isSameOrigin(origin: string | null, host: string | null): boolean {
  if (!origin || !host) return false;
  try { return new URL(origin).host === host; } catch { return false; }
}

/**
 * The key check in withApiKey also compares the browser's Origin with the key's allowed origins, to keep a key from being
 * used on other people's pages. The settings page is served by this server itself, so its own Origin is not "another
 * page": it is passed on without one. The key is still required, and a request from any other origin is untouched.
 * (Only the Host header is trusted for this: a browser cannot set it, unlike X-Forwarded-Host.)
 */
export function withoutOwnOrigin(req: NextRequest): NextRequest {
  if (!isSameOrigin(req.headers.get('origin'), req.headers.get('host'))) return req;
  const headers = new Headers(req.headers);
  headers.delete('origin');
  return new NextRequest(req, { headers });
}
