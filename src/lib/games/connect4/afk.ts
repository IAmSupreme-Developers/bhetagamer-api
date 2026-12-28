/**
 * afk.ts: how long a Connect 4 player has to move, and how many automatic moves the server may play for a player who does not,
 * decided once when the match starts.
 *
 * Connect 4 owns this entirely (no shared file; the other games have their own): the tenant's backend sends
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
 * Connect 4's own default (90 s, warning at 60 s). Anything missing, not a number or not finite is ignored on its own; the rest still apply.
 */
import type { Cell } from '@beta-gamer/connect4';

export interface C4Afk {
  timeoutSeconds: number;
  /** Seconds LEFT when the warning is sent (the number the clients have always been given as `afkWarnSeconds`). */
  warnSeconds: number;
  maxAutoMoves: number;
}

export const C4_AFK_BOUNDS = {
  minMs: 5_000,
  maxMs: 300_000,
  warnMarginMs: 1_000,
  maxAutoMoves: 10,
} as const;

const B = C4_AFK_BOUNDS;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** @param defaults what the room would have had before this feature (the fixed numbers), used when nothing is set */
export function resolveC4Afk(
  gameRules: unknown, shared: { timeoutMs?: unknown; warnMs?: unknown } | null | undefined, defaults: { timeoutSeconds: number; warnSeconds: number },
): C4Afk {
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
 * The column played for a player who ran out the AFK timeout when the match allows automatic moves: a column that is not full, chosen from
 * `ply` alone (the number of moves made so far), so it is the same every time for the same game. A plain move on purpose: it keeps the game
 * going, it does not play for the player. Null when every column is full. `cols` is the board's width (7).
 */
export function autoColumn(board: ReadonlyArray<Cell>, cols: number, ply: number): number | null {
  const open: number[] = [];
  for (let c = 0; c < cols; c++) if (board[c] === null) open.push(c); // the top row's cell is empty while the column has room
  if (open.length === 0) return null;
  return open[(Math.imul((ply | 0) + 1, 2654435761) >>> 0) % open.length]!;
}
