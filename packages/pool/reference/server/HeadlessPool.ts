/**
 * Headless pool simulation — no sprites, no canvas, no sounds.
 * Used server-side for bot play.
 */
import { vec, vecCopy, resolveBallCollision, isInPocket, isValidPlacement, stepBall } from '../lib/physics';
import {
  TurnState, PlayerState,
  newTurnState, newPlayerState,
  recordFirstHit, handlePocket, resolveTurn, TurnOutcome,
} from '../lib/rules';
export interface BallState { index: number; x: number; y: number; visible: boolean; inHole: boolean; color: string; }

/** One recorded instant — every ball's position, for clients to replay. */
export interface PoolTrajectoryFrame {
  t:          number;              // seconds since the shot started
  balls:      { index: number; x: number; y: number }[];
  pocketed?:  number[];             // ball indices that dropped exactly on this frame
}

interface HBall {
  pos:     { x: number; y: number };
  vel:     { x: number; y: number };
  color:   string;
  moving:  boolean;
  inHole:  boolean;
  visible: boolean;
  index:   number;
}

export class HeadlessGameWorld {
  balls:      HBall[];
  players:    [PlayerState, PlayerState];
  turn:       0 | 1;
  turnState:  TurnState;
  shotInProgress = false;
  lastOutcome: TurnOutcome | null = null;

  constructor(ballStates: BallState[]) {
    this.balls   = ballStates.map(s => ({
      pos: { x: s.x, y: s.y }, vel: { x: 0, y: 0 },
      color: s.color, moving: false, inHole: s.inHole,
      visible: s.visible, index: s.index,
    }));
    this.players   = [newPlayerState(), newPlayerState()];
    this.turn      = 0;
    this.turnState = newTurnState();
  }

  get white() { return this.balls[15]; } // index 15 = white

  shoot(power: number, rotation: number) {
    const w = this.white;
    w.vel     = { x: 100 * Math.cos(rotation) * power, y: 100 * Math.sin(rotation) * power };
    w.moving  = true;
    w.inHole  = false;
    this.shotInProgress = true;
  }

  ballsMoving() { return this.balls.some(b => b.moving); }

  stepBall(b: HBall) {
    if (!b.moving || b.inHole) return null;
    const { newPos, newVel, event } = stepBall(b.pos, b.vel, b.moving);
    b.pos = newPos;
    b.vel = newVel;
    if (event === 'pocket') {
      b.moving = false; b.inHole = true; b.vel = { x: 0, y: 0 };
      return 'pocket';
    }
    if (Math.abs(b.vel.x) < 1 && Math.abs(b.vel.y) < 1) { b.vel = { x: 0, y: 0 }; b.moving = false; }
    return null;
  }

  update(): TurnOutcome | null {
    if (!this.shotInProgress) return null;

    for (let i = 0; i < this.balls.length; i++) {
      for (let j = i + 1; j < this.balls.length; j++) {
        const a = this.balls[i], b = this.balls[j];
        if (a.inHole || b.inHole || (!a.moving && !b.moving)) continue;
        const collided = resolveBallCollision(a.pos, a.vel, b.pos, b.vel);
        if (collided) {
          a.moving = true; b.moving = true;
          if (this.turnState.firstHitColor === null) {
            const hitColor = a.color === 'white' ? b.color : a.color;
            recordFirstHit(this.turnState, this.players[this.turn], hitColor as any);
          }
        }
      }
    }

    for (const ball of this.balls) {
      const event = this.stepBall(ball);
      if (event === 'pocket') {
        handlePocket(this.turnState, this.players[this.turn],
          this.players[(this.turn + 1) % 2 as 0|1], ball.color as any);
      }/*  else if (event === 'cushion' && this.turnState.firstHitColor !== null) {
        this.turnState.cushionReached = true;
      } */
    }

    if (!this.ballsMoving()) {
      const outcome = resolveTurn(this.turnState, this.turn, this.players);
      this.lastOutcome = outcome;
      if (outcome.switchTurn) this.turn = (this.turn + 1) % 2 as 0|1;
      this.shotInProgress = false;
      this.turnState = newTurnState();
      return outcome;
    }
    return null;
  }

  runToCompletion(): { outcome: TurnOutcome; steps: number } {
    let outcome: TurnOutcome | null = null;
    let steps = 0;
    while ((!outcome || this.ballsMoving()) && steps++ < 20000) {
      outcome = this.update();
    }
    return { outcome: outcome ?? resolveTurn(this.turnState, this.turn, this.players), steps };
  }

  /**
   * Same simulation as runToCompletion(), plus a position recording clients
   * can replay. Nothing about the physics changes — update()/stepBall() are
   * untouched — this only adds bookkeeping around the existing loop.
   *
   * recordEveryNTicks: DELTA is 1/100s (see constants.ts), so every 3rd tick
   * is ~33fps — smooth enough to animate, far less data than every tick.
   */
  runToCompletionRecorded(recordEveryNTicks = 3): {
    outcome: TurnOutcome;
    steps: number;
    trajectory: PoolTrajectoryFrame[];
  } {
    const trajectory: PoolTrajectoryFrame[] = [];
    let outcome: TurnOutcome | null = null;
    let steps = 0;

    // record the pre-shot frame so clients have a t=0 starting point
    trajectory.push(this.snapshotFrame(0));

    while ((!outcome || this.ballsMoving()) && steps++ < 20000) {
      const pocketedThisTick = new Set(
        this.balls.filter(b => b.inHole).map(b => b.index)
      );
      outcome = this.update();
      const newlyPocketed = this.balls
        .filter(b => b.inHole && !pocketedThisTick.has(b.index))
        .map(b => b.index);

      if (newlyPocketed.length > 0 || steps % recordEveryNTicks === 0) {
        trajectory.push(this.snapshotFrame(steps, newlyPocketed));
      }
    }

    // always end on the true rest frame, even if it falls off the interval
    trajectory.push(this.snapshotFrame(steps));

    return {
      outcome: outcome ?? resolveTurn(this.turnState, this.turn, this.players),
      steps,
      trajectory,
    };
  }

  private snapshotFrame(tick: number, pocketedIndices: number[] = []): PoolTrajectoryFrame {
    return {
      t: tick * (1 / 100), // DELTA — keep in sync with constants.ts if that ever changes
      balls: this.balls.map(b => ({ index: b.index, x: b.pos.x, y: b.pos.y })),
      ...(pocketedIndices.length > 0 ? { pocketed: pocketedIndices } : {}),
    };
  }

  getBallStates(): BallState[] {
    return this.balls.map(b => ({
      index: b.index, x: b.pos.x, y: b.pos.y,
      visible: b.inHole ? false : b.visible,
      inHole: b.inHole, color: b.color,
    }));
  }

  snapshot() {
    return {
      balls:   this.balls.map(b => ({ ...b, pos: {...b.pos}, vel: {...b.vel} })),
      players: [{ ...this.players[0] }, { ...this.players[1] }] as [PlayerState, PlayerState],
      turn:    this.turn,
    };
  }

  restore(snap: ReturnType<typeof this.snapshot>) {
    snap.balls.forEach((s, i) => {
      this.balls[i] = { ...s, pos: {...s.pos}, vel: {...s.vel} };
    });
    this.players  = [{ ...snap.players[0] }, { ...snap.players[1] }];
    this.turn     = snap.turn;
    this.turnState = newTurnState();
    this.shotInProgress = false;
  }
}

// ── Bot shot search (synchronous, server-safe) ────────────────────────────────

const ITER = { easy: 20, medium: 100, hard: 400 };

function evalShot(world: HeadlessGameWorld, power: number, rotation: number): number {
  const snap = world.snapshot();
  world.shoot(power, rotation);
  const { outcome } = world.runToCompletion();
  const balls   = world.balls;

  let score = 1;
  // Spread bonus
  for (let i = 0; i < balls.length; i++)
    for (let j = i + 1; j < balls.length; j++) {
      const a = balls[i], b = balls[j];
      if (a.color === 'white' || b.color === 'white' || a.inHole || b.inHole) continue;
      score += Math.sqrt((a.pos.x-b.pos.x)**2 + (a.pos.y-b.pos.y)**2);
    }
  score /= 5800;
  if (outcome.foul) score -= 3000;
  const curColor = snap.players[snap.turn].color;
  score += 2000 * world.balls.filter(b => b.inHole && b.color === curColor).length;
  if (outcome.gameWon && !outcome.foul) score += 100000;

  world.restore(snap);
  return score;
}

export function findBestShotSync(
  world: HeadlessGameWorld,
  difficulty: 'easy' | 'medium' | 'hard',
): { power: number; rotation: number } {
  const iters = ITER[difficulty];
  let best = { power: 30 + Math.random() * 45, rotation: Math.random() * Math.PI * 2 - Math.PI, score: -Infinity };

  for (let i = 0; i < iters; i++) {
    const candidate = i % 10 === 0 || best.score === -Infinity
      ? { power: 20 + Math.random() * 55, rotation: Math.random() * Math.PI * 2 - Math.PI }
      : {
          power:    Math.max(10, Math.min(75, best.power + (Math.random() * 30 - 15))),
          rotation: best.rotation + (Math.random() * 0.8 - 0.4),
        };
    const score = evalShot(world, candidate.power, candidate.rotation);
    if (score > best.score) best = { ...candidate, score };
  }

  // Easy: add noise to degrade quality
  if (difficulty === 'easy') {
    best.rotation += (Math.random() * 0.6 - 0.3);
    best.power     = Math.max(10, best.power + (Math.random() * 20 - 10));
  }

  return { power: best.power, rotation: best.rotation };
}
