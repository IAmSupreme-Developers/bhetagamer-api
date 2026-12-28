import type { ChessConfig } from './types';

/** What a match gets when nobody asks for anything else. These are the numbers the server has always used. */
export const DEFAULT_CONFIG: ChessConfig = {
  initialMs: 600_000,
  incrementMs: 0,
  afkWarnMs: 60_000,
  afkTimeoutMs: 90_000,
  maxAutoMoves: 0,
  repetition: true,
};

/** Shortest and longest a tenant can set. The server cuts anything outside these. */
export const CONFIG_BOUNDS = {
  initialMs: [10_000, 10_800_000],
  incrementMs: [0, 300_000],
  afkTimeoutMs: [5_000, 600_000],
  maxAutoMoves: [0, 10],
  /** The warning needs room on both sides: at least this long after the turn starts and before the timeout. */
  warnMarginMs: 1_000,
} as const;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/**
 * The config of one match. Never throws: a value that is missing, not a number or not finite is ignored on its own and the rest
 * still apply; numbers are rounded and cut to CONFIG_BOUNDS.
 *
 *   gameRules = {
 *     initialMs?, incrementMs?,            // the clock
 *     maxAutoMoves?,                        // automatic moves in a row before a forfeit (0 = forfeit at the AFK timeout)
 *     repetition?,                          // threefold repetition is a draw (default true; false = never)
 *     afk?: { warnMs?, timeoutMs? },        // the AFK warning and timeout
 *   }
 *
 * `shared` is the session's platform-wide afkConfig ({ timeoutMs, warnMs }): it is used for the AFK numbers when `gameRules.afk`
 * does not say, so a tenant that already sets it keeps working. Precedence: gameRules.afk, then shared, then the defaults.
 */
export function resolveChessConfig(gameRules?: unknown, shared?: { timeoutMs?: unknown; warnMs?: unknown } | null): ChessConfig {
  const d = DEFAULT_CONFIG;
  const rules = isObj(gameRules) ? gameRules : {};
  const afk = isObj(rules.afk) ? rules.afk : {};
  const B = CONFIG_BOUNDS;

  const initialMs = isNum(rules.initialMs) ? clamp(Math.round(rules.initialMs), B.initialMs[0], B.initialMs[1]) : d.initialMs;
  const incrementMs = isNum(rules.incrementMs) ? clamp(Math.round(rules.incrementMs), B.incrementMs[0], B.incrementMs[1]) : d.incrementMs;
  const maxAutoMoves = isNum(rules.maxAutoMoves) ? clamp(Math.round(rules.maxAutoMoves), B.maxAutoMoves[0], B.maxAutoMoves[1]) : d.maxAutoMoves;
  const repetition = typeof rules.repetition === 'boolean' ? rules.repetition : d.repetition;

  const sharedOk = !!shared && isNum(shared.timeoutMs) && isNum(shared.warnMs) && shared.timeoutMs > 0;
  const baseTimeout = sharedOk ? clamp(Math.round(shared!.timeoutMs as number), B.afkTimeoutMs[0], B.afkTimeoutMs[1]) : d.afkTimeoutMs;
  const baseRatio = sharedOk ? clamp((shared!.warnMs as number) / (shared!.timeoutMs as number), 0.05, 0.95) : d.afkWarnMs / d.afkTimeoutMs;

  // `afk.timeoutMs` is what a tenant sends; `afkTimeoutMs` is the resolved form, so resolving a resolved config changes nothing.
  const askedTimeout = isNum(afk.timeoutMs) ? afk.timeoutMs : rules.afkTimeoutMs;
  const askedWarn = isNum(afk.warnMs) ? afk.warnMs : rules.afkWarnMs;
  const afkTimeoutMs = isNum(askedTimeout) ? clamp(Math.round(askedTimeout), B.afkTimeoutMs[0], B.afkTimeoutMs[1]) : baseTimeout;
  const hi = afkTimeoutMs - B.warnMarginMs;
  const afkWarnMs = isNum(askedWarn)
    ? clamp(Math.round(askedWarn), B.warnMarginMs, hi)
    : clamp(Math.round(afkTimeoutMs * baseRatio), B.warnMarginMs, hi);

  return { initialMs, incrementMs, afkWarnMs, afkTimeoutMs, maxAutoMoves, repetition };
}
