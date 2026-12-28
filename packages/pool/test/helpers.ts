import { HeadlessGameWorld } from '../reference/server/HeadlessPool';
import type { BallState } from '../reference/server/HeadlessPool';
import { initialState } from '../src/index';
import type { PoolState, Shot } from '../src/index';

/** A small seeded generator for the tests (the package itself never calls Math.random). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomShot(r: () => number): Shot {
  return { power: 5 + r() * 75, rotation: (r() * 2 - 1) * Math.PI };
}

/** What the original server did for one shot: the handler's rebuild of a HeadlessGameWorld, then shoot + runToCompletionRecorded. */
export function originalShot(state: PoolState, shot: Shot) {
  const bs: BallState[] = state.balls.map(b => ({ index: b.index, x: b.x, y: b.y, visible: b.visible, inHole: b.inHole, color: b.color }));
  const w = new HeadlessGameWorld(bs);
  w.turn = state.turn;
  w.players[0].color = state.players[0].group; w.players[0].matchScore = state.players[0].score;
  w.players[1].color = state.players[1].group; w.players[1].matchScore = state.players[1].score;
  w.shoot(Math.min(shot.power, 75), shot.rotation);
  const { outcome, steps, trajectory } = w.runToCompletionRecorded();
  return { world: w, outcome, steps, trajectory };
}

/** The state the original handler stored after a shot (same fields as PoolState). */
export function originalNext(state: PoolState, shot: Shot): { state: PoolState; foul: boolean; gameWon: boolean; winner: 0 | 1 | null } {
  const o = originalShot(state, shot);
  const w = o.world;
  const next: PoolState = {
    balls: w.getBallStates().map(b => ({ id: state.balls[b.index].id, index: b.index, color: b.color as never, x: b.x, y: b.y, inHole: b.inHole, visible: b.visible })),
    turn: o.outcome.switchTurn ? ((state.turn === 0 ? 1 : 0) as 0 | 1) : state.turn,
    players: [{ group: w.players[0].color as never, score: w.players[0].matchScore }, { group: w.players[1].color as never, score: w.players[1].matchScore }],
    ballInHand: o.outcome.foul,
    foul: o.outcome.foul,
    gameOver: o.outcome.gameWon,
    winner: o.outcome.gameWon ? o.outcome.winner : null,
  };
  return { state: next, foul: o.outcome.foul, gameWon: o.outcome.gameWon, winner: o.outcome.winner };
}

export { initialState };

export function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o as object)) deepFreeze((o as Record<string, unknown>)[k]);
  }
  return o;
}
