/**
 * Rules — pure game-rule logic.
 * No rendering, no physics, no I/O.
 * Tracks what happened this turn and decides validity.
 */
import { BallColor } from './constants';

export interface TurnState {
  firstHitColor:  BallColor | null;  // color of first non-white ball touched
  pocketedColors: BallColor[];       // colors pocketed this turn
  foul:           boolean;
  scored:         boolean;           // current player pocketed own ball
  won:            boolean;
}

export function newTurnState(): TurnState {
  return { firstHitColor: null, pocketedColors: [], foul: false, scored: false, won: false };
}

export interface PlayerState {
  color:      BallColor | null;  // assigned group color
  matchScore: number;            // balls pocketed this match
  totalScore: number;            // matches won
}

export function newPlayerState(): PlayerState {
  return { color: null, matchScore: 0, totalScore: 0 };
}

// ─── Collision validity ───────────────────────────────────────────────────────

/** Call when cue ball first touches another ball. */
export function recordFirstHit(turn: TurnState, player: PlayerState, hitColor: BallColor) {
  if (turn.firstHitColor !== null) return; // already recorded
  turn.firstHitColor = hitColor;

  if (hitColor === 'black') {
    // Hitting black is only valid when player has cleared their group
    if (!player.color || player.matchScore < 7) turn.foul = true;
    return;
  }

  if (player.color && hitColor !== player.color) {
    turn.foul = true;
  }
}

// ─── Pocket handling ─────────────────────────────────────────────────────────

export interface PocketResult {
  foul:   boolean;
  scored: boolean;  // current player scored
  won:    boolean;
}

export function handlePocket(
  turn:          TurnState,
  curPlayer:     PlayerState,
  otherPlayer:   PlayerState,
  pocketedColor: BallColor,
): PocketResult {
  turn.pocketedColors.push(pocketedColor);

  if (pocketedColor === 'white') {
    turn.foul = true;
    // Cue ball in pocket = foul, no win condition from this
    return { foul: true, scored: false, won: false };
  }

  if (pocketedColor === 'black') {
    turn.won = true;
    // Pocketing black before clearing group = foul (opponent wins)
    if (!curPlayer.color || curPlayer.matchScore < 7) turn.foul = true;
    return { foul: turn.foul, scored: false, won: true };
  }

  // Assign group on first colored ball pocketed
  if (!curPlayer.color) {
    curPlayer.color    = pocketedColor;
    otherPlayer.color  = pocketedColor === 'red' ? 'yellow' : 'red';
  }

  if (pocketedColor === curPlayer.color) {
    curPlayer.matchScore++;
    turn.scored = true;
    return { foul: false, scored: true, won: false };
  }

  // Wrong color — opponent scores, foul
  otherPlayer.matchScore++;
  turn.foul = true;
  return { foul: true, scored: false, won: false };
}

// ─── End-of-turn resolution ───────────────────────────────────────────────────

export interface TurnOutcome {
  switchTurn: boolean;
  gameWon:    boolean;
  winner:     0 | 1 | null;
  foul:       boolean;
}

export function resolveTurn(
  turn:          TurnState,
  currentTurn:   0 | 1,
  players:       [PlayerState, PlayerState],
): TurnOutcome {
  // No first hit = foul
  if (turn.firstHitColor === null) turn.foul = true;

  if (turn.won) {
    const winner: 0 | 1 = turn.foul
      ? ((currentTurn + 1) % 2 as 0 | 1)
      : currentTurn;
    players[winner].totalScore++;
    return { switchTurn: false, gameWon: true, winner, foul: turn.foul };
  }

  const switchTurn = turn.foul || !turn.scored;
  return { switchTurn, gameWon: false, winner: null, foul: turn.foul };
}
