import type { MatchConfig } from '../../gaas/types';

export const LUDO_MATCH_CONFIG: MatchConfig = {
  groupMinSize: 1,
  groupMaxSize: 1,
  groupWaitMs:  15_000,
  minGroups:    2,
  maxGroups:    4,
  lobbyWaitMs:  10_000,
};

export type LudoColor = 'red' | 'green' | 'yellow' | 'blue';
export const LUDO_COLORS: LudoColor[] = ['red', 'blue', 'yellow', 'green'];

export interface LudoRules {
  // ── Core ──────────────────────────────────────────────────────────────────
  tokensPerPlayer:      number;   // 4 standard
  boardSize:            number;   // 52 — the standard Ludo count, confirmed against a real board
  homeStraightLen:      number;   // 5 standard

  // ── Safe squares ──────────────────────────────────────────────────────────
  /** Absolute board positions (0-51) where capture is not allowed */
  safeSquares: number[];

  /**
   * Two or more tokens from the same player on the same square create a
   * temporary safe zone. Opponents cannot land there.
   */
  stackActivatesSafeZone: boolean;

  /**
   * A stack of 2+ blocks the path — opponents cannot pass through.
   * Only meaningful when stackActivatesSafeZone is true.
   */
  stackBlocksPath: boolean;

  // ── Extra roll rules ──────────────────────────────────────────────────────
  sixGrantsExtraRoll:     boolean;
  captureGrantsExtraRoll: boolean;
  finishGrantsExtraRoll:  boolean;
  maxConsecutiveSixes:    number;

  // ── Start rules ───────────────────────────────────────────────────────────
  /**
   * How many sixes are required to move a token out of home base.
   * Standard = 1. Some variants require 2.
   */
  sixesToStart: number;

  /**
   * OPTIONAL, set per match from the tenant's gameRules.placesPaid (see ./places.ts): the match ends once this many players have finished.
   * Left out, every place is played (the original behaviour).
   */
  placesPaid?: number;

  // ── Animation timings (ms) ────────────────────────────────────────────────
  // Single source of truth — socket-handlers reads from here, client matches.
  rollAnimationMs: number;
  showNumberMs:    number;
  pawnMoveMs:      number;
  pawnCaptureMs:   number;
  pawnExitBaseMs:  number;
  turnHandoffMs:   number;
}

// ── Standard ruleset ──────────────────────────────────────────────────────────
export const LUDO_RULES: LudoRules = {
  tokensPerPlayer:        4,
  // 🐛 boardSize reverted 56→52 — confirmed directly against a real
  // board's exact coordinates (the 56-cell version solved a
  // connectivity problem based on a wrong premise; see LudoBoard.tsx's
  // own PATH comment for the full story). safeSquares updated to match
  // spawn=start (index 0 of each 13-cell block) + 8 steps. LUDO_COLORS
  // above stays ['red','blue','yellow','green'] — turn order must
  // match physical clockwise board position (verified against the
  // real board image: RED=top-left, BLUE=top-right, YELLOW=bottom-
  // right, GREEN=bottom-left).
  boardSize:              52,
  homeStraightLen:        5,
  safeSquares:            [0, 8, 13, 21, 26, 34, 39, 47],
  stackActivatesSafeZone: false,
  stackBlocksPath:        false,
  sixGrantsExtraRoll:     true,
  captureGrantsExtraRoll: true,
  finishGrantsExtraRoll:  false,
  maxConsecutiveSixes:    3,
  sixesToStart:           1,
  rollAnimationMs:        1_200,
  showNumberMs:           600,
  pawnMoveMs:             700,
  pawnCaptureMs:          800,
  pawnExitBaseMs:         500,
  turnHandoffMs:          300,
};

// ── Variant presets ───────────────────────────────────────────────────────────

/** Classic: stacks block path, finishing grants extra roll */
export const LUDO_RULES_CLASSIC: LudoRules = {
  ...LUDO_RULES,
  stackActivatesSafeZone: true,
  stackBlocksPath:        true,
  finishGrantsExtraRoll:  true,
};

/** Fast: fewer safe squares, no sixes limit, shorter animations */
export const LUDO_RULES_FAST: LudoRules = {
  ...LUDO_RULES,
  safeSquares:        [0, 13, 26, 39],
  maxConsecutiveSixes: 99,
  rollAnimationMs:    600,
  showNumberMs:       300,
  pawnMoveMs:         400,
  pawnCaptureMs:      400,
  pawnExitBaseMs:     250,
  turnHandoffMs:      150,
};