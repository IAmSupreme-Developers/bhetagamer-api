/**
 * How many cards each player is dealt at the start of a chkobe match. The tenant may ask for it per match with `gameRules: { initialHandSize: n }`
 * on POST /v1/sessions, which the API passes through untouched. Each game reads its own (no shared game config). Pure; tested in
 * test/chkobe-hand.test.ts.
 */
import { CHKOBE_MAX_HAND } from '@beta-gamer/chkobe';

/**
 * The hand this match asks for: `gameRules.initialHandSize` when it is a whole number of 1 or more, brought down to CHKOBE_MAX_HAND (6, the most
 * that can be dealt at every table from 2 to 8); anything else (missing, zero, negative, a fraction, not a number) is undefined, and the shipped
 * hand is played. The deck still has the last word (dealPlan), so a hand is never bigger than the table can be dealt.
 */
export function resolveHandSize(gameRules: unknown): number | undefined {
  if (typeof gameRules !== 'object' || gameRules === null || Array.isArray(gameRules)) return undefined;
  const n = (gameRules as { initialHandSize?: unknown }).initialHandSize;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) return undefined;
  return Math.min(n, CHKOBE_MAX_HAND);
}
