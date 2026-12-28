import { CUE_INDEX, DELTA, MAX_SHOT_POWER, MAX_SHOT_TICKS } from './constants';
import type { BallColor } from './constants';
import { cos, sin } from './mathx';
import { Body, collide, isValidPlacement, stepBody } from './physics';
import { handlePocket, newTurnState, recordFirstHit, resolveTurn, RulePlayer } from './rules';
import type { PoolBall, PoolEvent, PoolState, Shot, ShotOutcome, TrajectoryFrame } from './types';

export type ShotRejection = 'game_over' | 'bad_power' | 'bad_rotation';

export interface ShotResult {
  ok: true;
  state: PoolState;
  outcome: ShotOutcome;
  events: PoolEvent[];
  /** The cue ball was moved to `shot.cue` before the shot. False when it was not asked for, or not allowed. */
  placed: boolean;
  /** Ticks the shot took (100 per second). */
  steps: number;
  /** Position frames for replays. Only when asked for (`recordEvery`). */
  trajectory?: TrajectoryFrame[];
}

export type SimulateResult = ShotResult | { ok: false; reason: ShotRejection };

export interface SimulateOptions {
  /** Record a frame every N ticks (and on every pot). Omit for no trajectory. The server uses 3 (about 33 frames a second). */
  recordEvery?: number;
}

interface Sim extends Body { index: number; color: BallColor }

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Clamp a shot the way the server judges it: power must be positive, at most MAX_SHOT_POWER. `null` = not a shot. */
export function checkShot(shot: unknown): { ok: true; power: number; rotation: number } | { ok: false; reason: 'bad_power' | 'bad_rotation' } {
  const s = (typeof shot === 'object' && shot !== null ? shot : {}) as { power?: unknown; rotation?: unknown };
  if (!isNum(s.power) || s.power <= 0) return { ok: false, reason: 'bad_power' };
  if (!isNum(s.rotation)) return { ok: false, reason: 'bad_rotation' };
  return { ok: true, power: Math.min(s.power, MAX_SHOT_POWER), rotation: s.rotation };
}

/** May the player to shoot put the cue ball here? (Ball in hand only. Same test the server uses.) */
export function canPlaceCue(state: PoolState, pos: { x: number; y: number }): boolean {
  if (!state.ballInHand || !isNum(pos?.x) || !isNum(pos?.y)) return false;
  return isValidPlacement(pos, state.balls.map(b => ({ x: b.x, y: b.y, inHole: b.inHole, isWhite: b.index === CUE_INDEX })));
}

/**
 * Play one shot for the player whose turn it is and return the new state. Pure: the same state and shot give the same result on
 * every device. The caller checks who is shooting. With ball in hand, `shot.cue` (if legal) is where the cue ball starts; an illegal
 * or missing spot is ignored and the cue ball is shot from where it is.
 */
export function simulateShot(state: PoolState, shot: Shot, opts?: SimulateOptions): SimulateResult {
  if (state.gameOver) return { ok: false, reason: 'game_over' };
  const checked = checkShot(shot);
  if (!checked.ok) return { ok: false, reason: checked.reason };

  const sims: Sim[] = state.balls.map(b => ({
    index: b.index, color: b.color, x: b.x, y: b.y, vx: 0, vy: 0, moving: false, inHole: b.inHole,
  }));

  let placed = false;
  if (shot.cue && canPlaceCue(state, shot.cue)) {
    const w = sims[CUE_INDEX];
    w.x = shot.cue.x; w.y = shot.cue.y; w.inHole = false;
    placed = true;
  }

  const turn = state.turn;
  const players: [RulePlayer, RulePlayer] = [
    { color: state.players[0].group, matchScore: state.players[0].score },
    { color: state.players[1].group, matchScore: state.players[1].score },
  ];
  const cur = players[turn];
  const opp = players[turn === 0 ? 1 : 0];
  const ts = newTurnState();
  const events: PoolEvent[] = [];

  const w = sims[CUE_INDEX];
  w.vx = 100 * cos(checked.rotation) * checked.power;
  w.vy = 100 * sin(checked.rotation) * checked.power;
  w.moving = true;
  w.inHole = false;

  const every = opts?.recordEvery && opts.recordEvery > 0 ? Math.floor(opts.recordEvery) : 0;
  const trajectory: TrajectoryFrame[] | undefined = every ? [frame(sims, 0)] : undefined;

  let steps = 0;
  let moving = true;
  while (moving && steps < MAX_SHOT_TICKS) {
    steps++;
    for (let i = 0; i < sims.length; i++) {
      for (let j = i + 1; j < sims.length; j++) {
        const a = sims[i], b = sims[j];
        if (a.inHole || b.inHole || (!a.moving && !b.moving)) continue;
        if (collide(a, b)) {
          a.moving = true; b.moving = true;
          if (ts.firstHitColor === null) {
            const hit: BallColor = a.color === 'white' ? b.color : a.color;
            recordFirstHit(ts, cur, hit);
            events.push({ type: 'first_hit', color: hit });
          }
        }
      }
    }
    let pocketed: number[] | undefined;
    for (let i = 0; i < sims.length; i++) {
      const b = sims[i];
      if (stepBody(b) === 'pocket') {
        const before = cur.color;
        handlePocket(ts, cur, opp, b.color);
        events.push({ type: 'pot', id: state.balls[i].id, index: i, color: b.color });
        if (before === null && cur.color !== null) events.push({ type: 'group_assigned', player: turn, group: cur.color as 'red' | 'yellow' });
        (pocketed ??= []).push(i);
      }
    }
    moving = false;
    for (let i = 0; i < sims.length; i++) if (sims[i].moving) { moving = true; break; }
    if (trajectory && ((pocketed && pocketed.length) || steps % every === 0)) trajectory.push(frame(sims, steps, pocketed));
  }
  if (trajectory) trajectory.push(frame(sims, steps));

  const r = resolveTurn(ts, turn);
  const outcome: ShotOutcome = { foul: r.foul, gameWon: r.gameWon, winner: r.winner, switchTurn: r.switchTurn };
  if (outcome.foul) events.push({ type: 'foul' });
  if (outcome.gameWon && outcome.winner !== null) events.push({ type: 'game_over', winner: outcome.winner });

  const balls: PoolBall[] = sims.map((s, i) => ({
    id: state.balls[i].id, index: i, color: s.color, x: s.x, y: s.y, inHole: s.inHole, visible: !s.inHole,
  }));
  const next: PoolState = {
    balls,
    turn: outcome.switchTurn ? ((turn === 0 ? 1 : 0) as 0 | 1) : turn,
    players: [{ group: players[0].color as 'red' | 'yellow' | null, score: players[0].matchScore }, { group: players[1].color as 'red' | 'yellow' | null, score: players[1].matchScore }],
    // The server has always given the next player ball in hand after any foul (the engine models no other placement rule).
    ballInHand: outcome.foul,
    foul: outcome.foul,
    gameOver: outcome.gameWon,
    winner: outcome.gameWon ? outcome.winner : null,
  };
  const res: ShotResult = { ok: true, state: next, outcome, events, placed, steps };
  if (trajectory) res.trajectory = trajectory;
  return res;
}

function frame(sims: Sim[], tick: number, pocketed?: number[]): TrajectoryFrame {
  const f: TrajectoryFrame = { t: tick * DELTA, balls: sims.map(s => ({ index: s.index, x: s.x, y: s.y })) };
  if (pocketed && pocketed.length) f.pocketed = pocketed;
  return f;
}
