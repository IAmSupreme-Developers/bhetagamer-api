/**
 * How many places a chkobe match decides before it ends, and who took them. The tenant sets it per match with `gameRules: { placesPaid: n }` on
 * POST /v1/sessions, which the API passes through untouched; a winner-takes-all match (1) can end the moment the first player finishes instead of
 * playing on until every place is settled. Each game reads its own (no shared game config). Pure; tested in test/chkobe-places.test.ts.
 */

/**
 * The places this match decides: `gameRules.placesPaid` when it is a whole number from 1 to SIDES minus 1, else undefined (every place is
 * played, the original behaviour). A place belongs to a side (one player alone, or a team), so what is counted is the sides, not the players: a
 * table of 2v2 has two sides and can decide one place, whatever its four players. Sides minus 1 already decides every place, since the last one is
 * left over.
 */
export function resolvePlacesPaid(gameRules: unknown, sideCount: number): number | undefined {
  if (typeof gameRules !== 'object' || gameRules === null || Array.isArray(gameRules)) return undefined;
  const n = (gameRules as { placesPaid?: unknown }).placesPaid;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > sideCount - 1) return undefined;
  return n;
}

/** The finishing order to report: the winner first, then everyone else who finished, each once. */
export function finishingPlaces(winner: string | undefined, finished: ReadonlyArray<string> | undefined): string[] {
  const out: string[] = [];
  for (const id of [winner, ...(finished ?? [])]) if (typeof id === 'string' && !out.includes(id)) out.push(id);
  return out;
}
