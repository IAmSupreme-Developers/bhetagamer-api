/**
 * afk.ts: how long a Ludo player has to act, per action, decided once when the session is created.
 *
 * Ludo owns this entirely (no shared file): the tenant's backend sends `gameRules: { afk: {...} }` with POST
 * /v1/sessions, which the API passes through untouched; this module validates and clamps it, the same pattern as
 * archery/rules.ts. The server stays the authority: whatever a tenant asks for is cut to LUDO_AFK_BOUNDS, and the
 * EFFECTIVE values are sent to the clients (game:started, reconnect, spectate), so a client never counts down from a
 * number the server will not enforce.
 *
 *   gameRules.afk = {
 *     rollTimeoutMs?, rollWarnMs?,   // time to roll the die once it is your turn
 *     moveTimeoutMs?, moveWarnMs?,   // time to move a token once you have rolled
 *   }
 *
 * Precedence for each value: gameRules.afk, then the session's shared `afkConfig` (a tenant that already sets it keeps
 * working; it applies to both actions), then Ludo's own default. A field that is missing, not a number or not finite
 * is ignored on its own; the rest still apply.
 */

export type LudoAction = 'roll' | 'move';

export interface LudoAfkLimits {
  rollMs: number;
  rollWarnMs: number;
  moveMs: number;
  moveWarnMs: number;
  /** True when something the tenant asked for was outside the bounds and was cut to fit. */
  clamped: boolean;
}

/** The running clock for whoever must act now. `deadline` is server time (ms since epoch). */
export interface TurnClock {
  playerId: string;
  action: LudoAction;
  timeoutMs: number;
  warnMs: number;
  deadline: number;
}

export const LUDO_AFK_BOUNDS = {
  /** Shortest and longest time a tenant can set for one action. Same numbers as the platform's own AFK bounds. */
  minMs: 5_000,
  maxMs: 300_000,
  /** Used when neither gameRules.afk nor the session's afkConfig says anything. Unchanged from before this feature. */
  defaultMs: 15_000,
  /** The warning comes this fraction of the way through the timeout unless the tenant sets it. */
  defaultWarnRatio: 0.75,
  /** A warning needs room on both sides: at least this long after the start and before the timeout. */
  warnMarginMs: 1_000,
} as const;

const B = LUDO_AFK_BOUNDS;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/**
 * @param base the session's shared afkConfig, if any (already bounded by the platform)
 * @param gameRules the session's opaque gameRules, untrusted
 */
export function resolveLudoAfk(base: { timeoutMs: number; warnMs: number } | undefined, gameRules: unknown): LudoAfkLimits {
  const baseOk = !!base && isNum(base.timeoutMs) && isNum(base.warnMs) && base.timeoutMs > 0;
  const baseTimeout = baseOk ? clamp(Math.round(base!.timeoutMs), B.minMs, B.maxMs) : B.defaultMs;
  const ratio = baseOk ? clamp(base!.warnMs / base!.timeoutMs, 0.05, 0.95) : B.defaultWarnRatio;
  const afk = isObj(gameRules) && isObj(gameRules.afk) ? gameRules.afk : {};

  let clamped = false;
  const timeout = (asked: unknown): number => {
    if (!isNum(asked)) return baseTimeout;
    const r = Math.round(asked);
    const c = clamp(r, B.minMs, B.maxMs);
    if (c !== r) clamped = true;
    return c;
  };
  const warn = (asked: unknown, timeoutMs: number): number => {
    const hi = timeoutMs - B.warnMarginMs;
    if (!isNum(asked)) return clamp(Math.round(timeoutMs * ratio), B.warnMarginMs, hi);
    const r = Math.round(asked);
    const c = clamp(r, B.warnMarginMs, hi);
    if (c !== r) clamped = true;
    return c;
  };

  const rollMs = timeout(afk.rollTimeoutMs);
  const moveMs = timeout(afk.moveTimeoutMs);
  return { rollMs, rollWarnMs: warn(afk.rollWarnMs, rollMs), moveMs, moveWarnMs: warn(afk.moveWarnMs, moveMs), clamped };
}

/** Limits for a room persisted before per-action limits existed: its one pair of numbers applies to both actions. */
export function legacyLimits(timeoutMs: number, warnMs: number): LudoAfkLimits {
  return { rollMs: timeoutMs, rollWarnMs: warnMs, moveMs: timeoutMs, moveWarnMs: warnMs, clamped: false };
}

/** The pair startAfkTimer wants, for one action. */
export function afkFor(limits: LudoAfkLimits, action: LudoAction): { timeoutMs: number; warnMs: number } {
  return action === 'roll' ? { timeoutMs: limits.rollMs, warnMs: limits.rollWarnMs } : { timeoutMs: limits.moveMs, warnMs: limits.moveWarnMs };
}
