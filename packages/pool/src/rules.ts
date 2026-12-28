// The 8-ball rules the game has always had, as pure functions on a turn's bookkeeping. Oddities are kept on purpose and pinned by tests:
//  - the black may be hit or potted only after the player has potted 7 balls (a wrong-colour pot by the opponent counts for the
//    player it helps, so "7" is a count, not "my group is empty");
//  - a wrong-colour pot is a foul and gives the opponent a point;
//  - a shot where the cue ball touches nothing is a foul; there is no cushion rule, no called pocket, and no special 8-ball-on-the-break.
import type { BallColor } from './constants';

export interface TurnState {
  firstHitColor: BallColor | null;
  pocketedColors: BallColor[];
  foul: boolean;
  scored: boolean;
  won: boolean;
}

export function newTurnState(): TurnState {
  return { firstHitColor: null, pocketedColors: [], foul: false, scored: false, won: false };
}

export interface RulePlayer {
  color: BallColor | null;
  matchScore: number;
}

export function recordFirstHit(turn: TurnState, player: RulePlayer, hitColor: BallColor): void {
  if (turn.firstHitColor !== null) return;
  turn.firstHitColor = hitColor;
  if (hitColor === 'black') {
    if (!player.color || player.matchScore < 7) turn.foul = true;
    return;
  }
  if (player.color && hitColor !== player.color) turn.foul = true;
}

export function handlePocket(turn: TurnState, cur: RulePlayer, other: RulePlayer, pocketed: BallColor): void {
  turn.pocketedColors.push(pocketed);
  if (pocketed === 'white') { turn.foul = true; return; }
  if (pocketed === 'black') {
    turn.won = true;
    if (!cur.color || cur.matchScore < 7) turn.foul = true;
    return;
  }
  if (!cur.color) {
    cur.color = pocketed;
    other.color = pocketed === 'red' ? 'yellow' : 'red';
  }
  if (pocketed === cur.color) { cur.matchScore++; turn.scored = true; return; }
  other.matchScore++;
  turn.foul = true;
}

export interface RuleOutcome {
  switchTurn: boolean;
  gameWon: boolean;
  winner: 0 | 1 | null;
  foul: boolean;
}

export function resolveTurn(turn: TurnState, currentTurn: 0 | 1): RuleOutcome {
  if (turn.firstHitColor === null) turn.foul = true;
  if (turn.won) {
    const winner: 0 | 1 = turn.foul ? ((currentTurn + 1) % 2 as 0 | 1) : currentTurn;
    return { switchTurn: false, gameWon: true, winner, foul: turn.foul };
  }
  return { switchTurn: turn.foul || !turn.scored, gameWon: false, winner: null, foul: turn.foul };
}
