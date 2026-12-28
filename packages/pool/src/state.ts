import { RACK } from './constants';
import type { PoolBall, PoolState } from './types';

/** A fresh match: the rack, player 0 to break, nobody has a group. Deep-copy safe: all plain JSON. */
export function initialState(): PoolState {
  return {
    balls: RACK.map((r, index): PoolBall => ({ id: r.id, index, color: r.color, x: r.x, y: r.y, inHole: false, visible: true })),
    turn: 0,
    players: [{ group: null, score: 0 }, { group: null, score: 0 }],
    ballInHand: false,
    foul: false,
    gameOver: false,
    winner: null,
  };
}

/** `index` of the winning player or null; a short summary of the position for logs. */
export function status(state: PoolState): { gameOver: boolean; winner: 0 | 1 | null; turn: 0 | 1; ballInHand: boolean; remaining: { red: number; yellow: number } } {
  let red = 0;
  let yellow = 0;
  for (const b of state.balls) {
    if (b.inHole) continue;
    if (b.color === 'red') red++;
    else if (b.color === 'yellow') yellow++;
  }
  return { gameOver: state.gameOver, winner: state.winner, turn: state.turn, ballInHand: state.ballInHand, remaining: { red, yellow } };
}
