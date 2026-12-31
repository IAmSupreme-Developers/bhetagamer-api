import type { SessionPlayer } from './types';

/** A rating the tenant sent for a player: a whole number from 0 to 5000, or nothing. Anything else (text, NaN, negative, huge) is dropped, not guessed at. */
export function cleanRating(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  const r = Math.round(v);
  return r >= 0 && r <= 5000 ? r : undefined;
}

/**
 * The players of a new session, as the tenant sent them: the id, the name to show, and (optional) the rating to show next to the name.
 * Nothing else the request carries is trusted into the roster here.
 */
export function playersFromBody(raw: unknown[]): SessionPlayer[] {
  return raw.map((p) => {
    const o = (p ?? {}) as { id?: unknown; displayName?: unknown; rating?: unknown };
    const rating = cleanRating(o.rating);
    return { id: String(o.id), displayName: String(o.displayName || o.id), ...(rating !== undefined ? { rating } : {}) };
  });
}
