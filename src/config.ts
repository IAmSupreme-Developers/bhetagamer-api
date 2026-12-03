/**
 * Browser origins allowed to call this API (CORS) and to use your API key
 * from a browser. Comma-separated in env:
 *
 *   ALLOWED_ORIGINS=https://mygame.com,https://staging.mygame.com
 *
 * Server-to-server calls send no Origin header and are never affected.
 * Not a wildcard on purpose: a `*` policy would let any website's JS call
 * this API with your key.
 */
export function parseOrigins(): string[] {
  return (process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
}

/** CORS allowlist for proxy.ts — falls back to local dev so it's never empty. */
export const ALLOWED_ORIGINS: string[] = parseOrigins().length
  ? parseOrigins()
  : ['http://localhost:3000'];
