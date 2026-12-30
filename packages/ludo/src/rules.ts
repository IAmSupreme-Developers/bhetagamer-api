import type { LudoRules, LudoTimings, LudoWireRules } from './types';

/** Standard ruleset (the one the server runs today). */
export const LUDO_RULES: LudoRules = {
  tokensPerPlayer: 4,
  boardSize: 52,
  homeStraightLen: 5,
  safeSquares: [0, 8, 13, 21, 26, 34, 39, 47],
  stackActivatesSafeZone: false,
  stackBlocksPath: false,
  sixGrantsExtraRoll: true,
  captureGrantsExtraRoll: true,
  finishGrantsExtraRoll: false,
  maxConsecutiveSixes: 3,
  sixesToStart: 1,
};

/** Classic: stacks block the path, finishing grants an extra roll. */
export const LUDO_RULES_CLASSIC: LudoRules = {
  ...LUDO_RULES,
  safeSquares: [...LUDO_RULES.safeSquares],
  stackActivatesSafeZone: true,
  stackBlocksPath: true,
  finishGrantsExtraRoll: true,
};

/** Fast: fewer safe squares, no practical sixes limit. */
export const LUDO_RULES_FAST: LudoRules = {
  ...LUDO_RULES,
  safeSquares: [0, 13, 26, 39],
  maxConsecutiveSixes: 99,
};

/** Animation timings. Not rule data: the server sends them inside the wire rules for old clients. */
export const LUDO_TIMINGS: LudoTimings = {
  rollAnimationMs: 1_200,
  showNumberMs: 600,
  pawnMoveMs: 700,
  pawnCaptureMs: 800,
  pawnExitBaseMs: 500,
  turnHandoffMs: 300,
};

export const LUDO_TIMINGS_FAST: LudoTimings = {
  rollAnimationMs: 600,
  showNumberMs: 300,
  pawnMoveMs: 400,
  pawnCaptureMs: 400,
  pawnExitBaseMs: 250,
  turnHandoffMs: 150,
};

/**
 * Merge a ruleset and timings into the shape the server sends in
 * game:started and game:reconnected.
 */
export function toWireRules(rules: LudoRules, timings: LudoTimings = LUDO_TIMINGS): LudoWireRules {
  return { ...rules, safeSquares: [...rules.safeSquares], ...timings };
}

const NUMBER_FIELDS = ['tokensPerPlayer', 'maxConsecutiveSixes', 'sixesToStart'] as const;
const BOOLEAN_FIELDS = [
  'stackActivatesSafeZone',
  'stackBlocksPath',
  'sixGrantsExtraRoll',
  'captureGrantsExtraRoll',
  'finishGrantsExtraRoll',
] as const;

/**
 * Build a full ruleset from a partial override on top of LUDO_RULES.
 * boardSize and homeStraightLen are always forced to 52 and 5. A field with a
 * wrong type or a non-finite number falls back to the default for that field.
 */
export function resolveRules(override: Partial<LudoRules> = {}): LudoRules {
  const out: LudoRules = { ...LUDO_RULES, safeSquares: [...LUDO_RULES.safeSquares] };
  const o = override as Record<string, unknown>;
  for (const k of NUMBER_FIELDS) {
    const v = o[k];
    if (typeof v === 'number' && isFinite(v)) out[k] = v;
  }
  for (const k of BOOLEAN_FIELDS) {
    const v = o[k];
    if (typeof v === 'boolean') out[k] = v;
  }
  const safe = o.safeSquares;
  if (Array.isArray(safe) && safe.every(n => typeof n === 'number' && isFinite(n))) {
    out.safeSquares = safe.slice() as number[];
  }
  // placesPaid only exists when it is a whole number from 1; anything else leaves it out (every place is played)
  const paid = o.placesPaid;
  if (typeof paid === 'number' && Number.isInteger(paid) && paid >= 1) out.placesPaid = paid;
  return out;
}

/** Plain-words description of every rule. scripts/gen-readme.ts builds the README table from this. */
export const RULES: ReadonlyArray<{ key: keyof LudoRules; value: () => string; meaning: string }> = [
  { key: 'tokensPerPlayer', value: () => String(LUDO_RULES.tokensPerPlayer), meaning: 'Tokens each player starts with.' },
  { key: 'boardSize', value: () => '52 (fixed)', meaning: 'Cells on the shared ring. Fixed; kept on the wire only.' },
  { key: 'homeStraightLen', value: () => '5 (fixed)', meaning: 'Cells in each home stretch. Fixed; kept on the wire only.' },
  { key: 'safeSquares', value: () => LUDO_RULES.safeSquares.join(', '), meaning: 'Ring cells where a token cannot be captured.' },
  { key: 'stackActivatesSafeZone', value: () => String(LUDO_RULES.stackActivatesSafeZone), meaning: "When on, a mover with 2 or more of its own tokens on the landing cell is not capturing there (see the quirks list: this does not protect an opponent's stack)." },
  { key: 'stackBlocksPath', value: () => String(LUDO_RULES.stackBlocksPath), meaning: 'When on, an opponent stack of 2 or more blocks landing on its cell and passing it.' },
  { key: 'sixGrantsExtraRoll', value: () => String(LUDO_RULES.sixGrantsExtraRoll), meaning: 'Moving after a six gives another roll.' },
  { key: 'captureGrantsExtraRoll', value: () => String(LUDO_RULES.captureGrantsExtraRoll), meaning: 'A capture gives another roll.' },
  { key: 'finishGrantsExtraRoll', value: () => String(LUDO_RULES.finishGrantsExtraRoll), meaning: 'Finishing a token gives another roll.' },
  { key: 'maxConsecutiveSixes', value: () => String(LUDO_RULES.maxConsecutiveSixes), meaning: 'The roll that makes the running six count reach this value forfeits the turn.' },
  { key: 'sixesToStart', value: () => String(LUDO_RULES.sixesToStart), meaning: 'Running six count needed to leave base (1 is standard; 2 cannot work as designed, see quirk Q2).' },
  { key: 'placesPaid', value: () => 'not set', meaning: 'Optional. A whole number from 1: the match ends once that many players have finished (1 stops at the first finisher). Not set: every place is played.' },
];
