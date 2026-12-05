/**
 * Shared, game-agnostic formula for "how often should this bot's RNG
 * outcome be nudged toward one that favors it". Used by ludo (dice) and
 * chkobe (voluntary card draws) — the two games whose difficulty can't be
 * expressed purely through move-search depth, because the outcome that
 * actually matters (the roll, the drawn card) is server-authoritative, not
 * something the bot's own move-choice logic controls.
 *
 * Deliberately NOT wired into the shared socket-handler layer (there isn't
 * one for this) — each game keeps its own copy of the socket/session
 * reading glue, matching this codebase's existing convention (see ludo's
 * own resolveRoomAfkConfig comment for why per-game copies are preferred
 * over touching a shared file that every other game also imports). Only
 * this pure formula is actually shared.
 */

export type BotDifficulty = 'easy' | 'medium' | 'hard';

export interface BotBiasInfo {
  difficulty?: BotDifficulty;
  /** Chess-Elo-style rating, same field/default (1200) as Player.elo. Optional — falls back to the band midpoint when absent. */
  elo?: number;
}

export type BotBiasMap = Record<string, BotBiasInfo>;

const BANDS: Record<BotDifficulty, [number, number]> = {
  easy:   [0,    0   ],
  medium: [0.20, 0.50],
  hard:   [0.50, 0.80],
};

// The platform-wide default elo (see DEFAULT_ELO / `data.elo ?? 1200`
// throughout the socket handlers) is 1200 — chosen as the exact midpoint
// of this range so a bot with no elo opinion lands mid-band, not at an
// edge.
const ELO_FLOOR = 400;
const ELO_CEIL  = 2000;

function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

/**
 * Probability [0,1] that this player's next dice roll / voluntary card
 * draw should be nudged toward an outcome that favors them. 0 for
 * non-bots, absent difficulty, or 'easy' (easy bots are pure random, by
 * design — no favor at all).
 */
export function favorableOutcomeProbability(bias: BotBiasInfo | undefined): number {
  if (!bias?.difficulty || bias.difficulty === 'easy') return 0;

  const [min, max] = BANDS[bias.difficulty];
  const t = bias.elo == null ? 0.5 : clamp01((bias.elo - ELO_FLOOR) / (ELO_CEIL - ELO_FLOOR));
  return min + t * (max - min);
}
