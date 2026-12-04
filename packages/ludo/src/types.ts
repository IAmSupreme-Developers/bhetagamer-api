export type LudoColor = 'red' | 'blue' | 'yellow' | 'green';

export interface LudoToken {
  /** `${color}_${index}` */
  id: string;
  color: LudoColor;
  index: number;
  /** -1 base, 0 to 51 ring (absolute), 52 to 56 home stretch, 57 finished. */
  position: number;
  finished: boolean;
}

export interface LudoPlayerState {
  id: string;
  color: LudoColor;
  tokens: LudoToken[];
  rank?: number;
}

/** Canonical state. Derived values (movableTokens, lastEvent) are not part of it. */
export interface LudoState {
  players: LudoPlayerState[];
  currentTurn: number;
  dice: number | null;
  rolled: boolean;
  consecutiveSixes: number;
  gameOver: boolean;
  winners: string[];
}

export interface LudoRules {
  tokensPerPlayer: number;
  /** Fixed at 52. Kept on the wire for compatibility; the engine never reads it. */
  boardSize: 52;
  /** Fixed at 5. Kept on the wire for compatibility. */
  homeStraightLen: 5;
  safeSquares: number[];
  stackActivatesSafeZone: boolean;
  stackBlocksPath: boolean;
  sixGrantsExtraRoll: boolean;
  captureGrantsExtraRoll: boolean;
  finishGrantsExtraRoll: boolean;
  maxConsecutiveSixes: number;
  sixesToStart: number;
}

export interface LudoTimings {
  rollAnimationMs: number;
  showNumberMs: number;
  pawnMoveMs: number;
  pawnCaptureMs: number;
  pawnExitBaseMs: number;
  turnHandoffMs: number;
}

export type LudoWireRules = LudoRules & LudoTimings;

export interface LudoRoll {
  playerId: string;
  dice: number;
}
export interface LudoMove {
  playerId: string;
  tokenId: string;
}

export type LudoLegacyEvent =
  | { type: 'rolled'; playerId: string; dice: number }
  | { type: 'moved'; playerId: string; tokenId: string; from: number; to: number }
  | { type: 'captured'; playerId: string; tokenId: string; capturedTokenId: string }
  | { type: 'finished'; playerId: string; tokenId: string }
  | { type: 'stacked'; playerId: string; tokenId: string; position: number; stackSize: number };

export type LudoEvent =
  | LudoLegacyEvent
  | { type: 'turn_passed'; from: number; to: number; reason: 'no_moves' | 'three_sixes' | 'move_done' };

export type LudoRejection =
  | 'game_over'
  | 'not_your_turn'
  | 'already_rolled'
  | 'roll_first'
  | 'token_cannot_move'
  | 'bad_dice';

export type Applied =
  | { ok: true; state: LudoState; events: LudoEvent[] }
  | { ok: false; reason: LudoRejection };

export interface LudoWireState extends LudoState {
  movableTokens: string[];
  lastEvent?: LudoLegacyEvent;
}

export type LudoStatus =
  | { over: false }
  | { over: true; winner: string | undefined; winners: string[]; reason: 'game_over' };
