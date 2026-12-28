import type { PoolConfig } from './types';

/** What a match gets when nobody asks for anything else: the numbers the server has always used (90 s to shoot, warning at 60 s, no auto-shots). */
export const DEFAULT_CONFIG: PoolConfig = {
  afkWarnMs: 60_000,
  afkTimeoutMs: 90_000,
  maxAutoShots: 0,
};

/** Shortest and longest a tenant can set. The server cuts anything outside these. */
export const CONFIG_BOUNDS = {
  afkTimeoutMs: [5_000, 600_000],
  maxAutoShots: [0, 10],
  warnMarginMs: 1_000,
} as const;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/**
 * The config of one match. Never throws: a value that is missing, not a number or not finite is ignored on its own and the rest still
 * apply; numbers are rounded and cut to CONFIG_BOUNDS.
 *
 *   gameRules = {
 *     maxAutoShots?,                // automatic shots in a row before a forfeit (0 = forfeit at the first AFK timeout)
 *     afk?: { warnMs?, timeoutMs? } // the AFK warning and timeout
 *   }
 *
 * `shared` is the session's platform-wide afkConfig ({ timeoutMs, warnMs }); it fills the AFK numbers when `gameRules.afk` does not
 * say. Precedence: gameRules.afk, then shared, then the defaults. Resolving an already resolved config changes nothing.
 */
export function resolvePoolConfig(gameRules?: unknown, shared?: { timeoutMs?: unknown; warnMs?: unknown } | null): PoolConfig {
  const d = DEFAULT_CONFIG;
  const rules = isObj(gameRules) ? gameRules : {};
  const afk = isObj(rules.afk) ? rules.afk : {};
  const B = CONFIG_BOUNDS;

  const maxAutoShots = isNum(rules.maxAutoShots) ? clamp(Math.round(rules.maxAutoShots), B.maxAutoShots[0], B.maxAutoShots[1]) : d.maxAutoShots;

  const sharedOk = !!shared && isNum(shared.timeoutMs) && isNum(shared.warnMs) && shared.timeoutMs > 0;
  const baseTimeout = sharedOk ? clamp(Math.round(shared!.timeoutMs as number), B.afkTimeoutMs[0], B.afkTimeoutMs[1]) : d.afkTimeoutMs;
  const baseRatio = sharedOk ? clamp((shared!.warnMs as number) / (shared!.timeoutMs as number), 0.05, 0.95) : d.afkWarnMs / d.afkTimeoutMs;

  const askedTimeout = isNum(afk.timeoutMs) ? afk.timeoutMs : rules.afkTimeoutMs;
  const askedWarn = isNum(afk.warnMs) ? afk.warnMs : rules.afkWarnMs;
  const afkTimeoutMs = isNum(askedTimeout) ? clamp(Math.round(askedTimeout), B.afkTimeoutMs[0], B.afkTimeoutMs[1]) : baseTimeout;
  const hi = afkTimeoutMs - B.warnMarginMs;
  const afkWarnMs = isNum(askedWarn)
    ? clamp(Math.round(askedWarn), B.warnMarginMs, hi)
    : clamp(Math.round(afkTimeoutMs * baseRatio), B.warnMarginMs, hi);

  return { afkWarnMs, afkTimeoutMs, maxAutoShots };
}
