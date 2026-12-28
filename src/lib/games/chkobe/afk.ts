/**
 * afk.ts: how long a Chkobe player has to move, and how many automatic moves the server may play for a player who does not,
 * decided once when the match starts.
 *
 * Chkobe owns this entirely (no shared file; the other games have their own): the tenant's backend sends
 * `gameRules: { afk: { warnMs, timeoutMs }, maxAutoMoves }` with POST /v1/sessions, which the API passes through untouched; this module
 * validates and clamps it, the same pattern as ludo, archery and chess. The server stays the authority: whatever a tenant asks for is cut to
 * the bounds below, and the EFFECTIVE values go to the clients in `game:started` (afkTimeoutSeconds, afkWarnSeconds, maxAutoMoves).
 *
 *   gameRules = {
 *     afk?: { timeoutMs?, warnMs? },   // time to move; the warning comes warnMs after the turn started
 *     maxAutoMoves?,                    // automatic moves in a row before a forfeit (0 = forfeit at the timeout, as it has always been)
 *   }
 *
 * Precedence for each AFK value: gameRules.afk, then the session's shared `afkConfig` (a tenant that already sets it keeps working), then
 * Chkobe's own default (120 s, warning at 90 s). Anything missing, not a number or not finite is ignored on its own; the rest still apply.
 */

export interface ChkobeAfk {
  timeoutSeconds: number;
  /** Seconds LEFT when the warning is sent (the number the clients have always been given as `afkWarnSeconds`). */
  warnSeconds: number;
  maxAutoMoves: number;
}

export const CHKOBE_AFK_BOUNDS = {
  minMs: 5_000,
  maxMs: 300_000,
  warnMarginMs: 1_000,
  maxAutoMoves: 10,
} as const;

const B = CHKOBE_AFK_BOUNDS;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** @param defaults what the room would have had before this feature (the fixed numbers), used when nothing is set */
export function resolveChkobeAfk(
  gameRules: unknown, shared: { timeoutMs?: unknown; warnMs?: unknown } | null | undefined, defaults: { timeoutSeconds: number; warnSeconds: number },
): ChkobeAfk {
  const rules = isObj(gameRules) ? gameRules : {};
  const afk = isObj(rules.afk) ? rules.afk : {};
  const defTimeoutMs = defaults.timeoutSeconds * 1000;
  const defWarnMs = (defaults.timeoutSeconds - defaults.warnSeconds) * 1000;
  const sharedOk = !!shared && isNum(shared.timeoutMs) && isNum(shared.warnMs) && shared.timeoutMs > 0;
  const baseTimeout = sharedOk ? clamp(Math.round(shared!.timeoutMs as number), B.minMs, B.maxMs) : clamp(defTimeoutMs, B.minMs, B.maxMs);
  const baseRatio = sharedOk ? clamp((shared!.warnMs as number) / (shared!.timeoutMs as number), 0.05, 0.95) : clamp(defWarnMs / defTimeoutMs, 0.05, 0.95);

  const timeoutMs = isNum(afk.timeoutMs) ? clamp(Math.round(afk.timeoutMs), B.minMs, B.maxMs) : baseTimeout;
  const hi = timeoutMs - B.warnMarginMs;
  const warnAfterMs = isNum(afk.warnMs)
    ? clamp(Math.round(afk.warnMs), B.warnMarginMs, hi)
    : clamp(Math.round(timeoutMs * baseRatio), B.warnMarginMs, hi);
  const maxAutoMoves = isNum(rules.maxAutoMoves) ? clamp(Math.round(rules.maxAutoMoves), 0, B.maxAutoMoves) : 0;
  return { timeoutSeconds: timeoutMs / 1000, warnSeconds: (timeoutMs - warnAfterMs) / 1000, maxAutoMoves };
}

/**
 * What the server plays for a player who ran out the AFK timeout when the match allows automatic moves: the first card (in id order) that
 * the table accepts, else a draw. `valid` is the engine's own check (validatePlay), so the server never plays something the rules would
 * refuse. The same hand and table always give the same card. A plain play on purpose: it keeps the game going, it does not play for the
 * player. Returns the card id, or null when nothing in the hand is playable (the caller then draws).
 */
export function autoCardId(hand: ReadonlyArray<{ id: string }>, valid: (cardId: string) => boolean): string | null {
  const ids = hand.map((c) => c.id).sort();
  for (const id of ids) if (valid(id)) return id;
  return null;
}

/** The suit declared when a played card asks for one (a joker): the suit the player holds most of, ties broken by name; hearts for an empty hand. */
export function autoSuit(hand: ReadonlyArray<{ suit: string; isJoker?: boolean }>): string {
  const count: Record<string, number> = {};
  for (const c of hand) if (!c.isJoker) count[c.suit] = (count[c.suit] ?? 0) + 1;
  const best = Object.keys(count).sort((a, b) => count[b]! - count[a]! || (a < b ? -1 : 1))[0];
  return best ?? 'hearts';
}
