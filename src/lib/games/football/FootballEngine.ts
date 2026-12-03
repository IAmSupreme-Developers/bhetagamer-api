/**
 * Nokia-style arcade football: continuous top-down movement + ball physics, not full football
 * rules — no throw-ins/corners/goal-kicks, top/bottom walls and off-target goal-line edges simply
 * bounce. Landscape pitch — goals on the LEFT/RIGHT edges, not top/bottom (portrait was a real
 * design mistake in the first version; every 2-player top-down sports game on a phone is wider
 * than tall). 1v1 only (see game-configs.ts's groupMinSize/groupMaxSize/minGroups/maxGroups).
 *
 * Modeled on FightArenaEngine.ts's realtime shape, but movement here is acceleration-toward-input
 * + friction (not FightArenaEngine's instant velocity-from-input) — a continuously-controlled
 * sports character needs a softer feel than a fighter's snappy strafing.
 *
 * Gameplay phases (celebration, kickoff, and whatever comes later — offside review, a player
 * substitution, anything with a "hold play for N ms, then do something, then resume" shape) are a
 * generic queue, not a hardcoded single kickoffFreezeMs flag like the first version had. A goal
 * pushes ['celebration', 'kickoff'] onto the queue; tick() drains it one phase at a time. Adding a
 * new phase later is "push it onto the queue somewhere," not an engine redesign — the client only
 * ever needs `phase.id` (a string) and `phase.frozen` to render *something* reasonable, even for a
 * phase id it's never seen before (see serialize()).
 */

import type { GameEngine, GameOverResult, EventBusLike } from '../shared/engine/game-engine';

interface FootballPlayerState {
  id: string;
  side: 0 | 1; // 0 defends x=0 (left goal), attacks x=width; 1 is the mirror
  x: number; y: number;
  vx: number; vy: number;
  /** Last-received input intent — tick() accelerates toward this every frame, so a player kept
   *  moving between two of the client's throttled sends rather than snapping to a stop the
   *  instant no fresh input has arrived yet. Reset to 0 on kickoff — see resetForKickoff(). */
  inputX: number; inputY: number;
  /** Last meaningful input direction, unit vector — what a kick aims along when the stick is
   *  neutral at the moment of release. */
  facingX: number; facingY: number;
  charging: boolean;
  chargeMs: number;
  kickCooldownMs: number;
}

interface BallState { x: number; y: number; vx: number; vy: number; }

interface GamePhase {
  id: string;
  remainingMs: number;
  /** Whether player/ball physics and kick resolution are suspended while this phase runs. */
  frozen: boolean;
}

export interface FootballState {
  players: FootballPlayerState[];
  ball: BallState;
  score: [number, number]; // indexed by side
  elapsedMs: number;
  /** Current phase, or null during normal play. Only ever one active at a time — the rest of the
   *  sequence sits in phaseQueue below. */
  phase: GamePhase | null;
  /** Phases still to come after the current one ends, in order. Whatever pushed the current
   *  phase (scoreGoal(), currently the only caller) pushes the WHOLE sequence at once. */
  phaseQueue: Array<{ id: string; durationMs: number; frozen: boolean }>;
}

/** Intent, not outcome — docs/5/03, same convention as FightArenaInput. */
export interface FootballInput {
  moveX: number; // -1..1
  moveY: number; // -1..1
  kicking: boolean; // held while charging a kick, released to strike
}

export interface FootballConfig {
  bounds: { width: number; height: number };
  matchDurationMs: number;
}

const PLAYER_RADIUS = 16;
const BALL_RADIUS = 9;
const GOAL_MOUTH_WIDTH = 140; // now measured along Y — the mouth is a vertical gap in the left/right wall

const MAX_SPEED = 220;          // u/s
const ACCEL = 900;              // u/s^2, toward the input direction
const FRICTION_DECEL = 700;     // u/s^2, toward zero when input is idle
const CHARGE_MOVE_SPEED_FACTOR = 0.45; // movement slowed while charging a kick

const BALL_LINEAR_DECEL = 180;  // u/s^2, rolling friction
const WALL_RESTITUTION = 0.75;

const DRIBBLE_RANGE = PLAYER_RADIUS + BALL_RADIUS + 6; // contact radius for "possession"
const DRIBBLE_FOLLOW_LERP = 0.25; // ball velocity/position eases this fraction toward the possessing player, per tick

const CHARGE_MAX_MS = 700;
const KICK_MIN_SPEED = 260;
const KICK_MAX_SPEED = 620;
const KICK_COOLDOWN_MS = 150;

// Goal → celebration (ball/players frozen exactly where the goal happened, no snap-back) →
// kickoff (positions actually reset here, still frozen) → null (play resumes).
const CELEBRATION_MS = 1500;
const KICKOFF_MS = 800;

function moveToward(current: number, target: number, maxDelta: number): number {
  if (current < target) return Math.min(current + maxDelta, target);
  if (current > target) return Math.max(current - maxDelta, target);
  return current;
}

function decelerateToZero(vx: number, vy: number, decel: number): [number, number] {
  const speed = Math.hypot(vx, vy);
  if (speed <= 0) return [0, 0];
  const dec = Math.min(speed, decel);
  const scale = (speed - dec) / speed;
  return [vx * scale, vy * scale];
}

export class FootballEngine implements GameEngine<FootballState, FootballInput, FootballConfig> {
  readonly pacing = 'realtime' as const;
  private bounds: FootballConfig['bounds'] = { width: 640, height: 360 };
  private matchDurationMs = 75_000;

  private spawnFor(side: 0 | 1): { x: number; y: number } {
    const y = this.bounds.height / 2;
    return side === 0
      ? { x: 80, y }
      : { x: this.bounds.width - 80, y };
  }

  initialize(groups: string[][], config: FootballConfig): FootballState {
    this.bounds = config.bounds;
    this.matchDurationMs = config.matchDurationMs;

    const players: FootballPlayerState[] = [0, 1].map((side) => {
      const id = groups[side]?.[0];
      const spawn = this.spawnFor(side as 0 | 1);
      const facingX = side === 0 ? 1 : -1; // faces toward the opponent's goal at kickoff
      return {
        id, side: side as 0 | 1,
        x: spawn.x, y: spawn.y, vx: 0, vy: 0,
        inputX: 0, inputY: 0,
        facingX, facingY: 0,
        charging: false, chargeMs: 0, kickCooldownMs: 0,
      };
    });

    return {
      players,
      ball: { x: this.bounds.width / 2, y: this.bounds.height / 2, vx: 0, vy: 0 },
      score: [0, 0],
      elapsedMs: 0,
      phase: null,
      phaseQueue: [],
    };
  }

  validateInput(_state: FootballState, _playerId: string, input: FootballInput): boolean {
    return Math.hypot(input.moveX, input.moveY) <= 1;
  }

  processInput(state: FootballState, playerId: string, input: FootballInput, _bus: EventBusLike): FootballState {
    const p = state.players.find((x) => x.id === playerId);
    if (!p) return state;

    p.inputX = input.moveX;
    p.inputY = input.moveY;
    const mag = Math.hypot(input.moveX, input.moveY);
    if (mag > 0.1) { p.facingX = input.moveX / mag; p.facingY = input.moveY / mag; }

    if (input.kicking && !p.charging) {
      p.charging = true;
      p.chargeMs = 0;
    } else if (!input.kicking && p.charging) {
      // Release — resolve the kick now if in range and off cooldown. Direction is the
      // current stick vector, or the last-faced direction if the stick is neutral.
      if (p.kickCooldownMs <= 0) {
        const dx = state.ball.x - p.x, dy = state.ball.y - p.y;
        if (Math.hypot(dx, dy) <= DRIBBLE_RANGE) {
          let dirX = p.inputX, dirY = p.inputY;
          const dirMag = Math.hypot(dirX, dirY);
          if (dirMag > 0.1) { dirX /= dirMag; dirY /= dirMag; } else { dirX = p.facingX; dirY = p.facingY; }
          const fraction = Math.min(1, p.chargeMs / CHARGE_MAX_MS);
          const speed = KICK_MIN_SPEED + fraction * (KICK_MAX_SPEED - KICK_MIN_SPEED);
          state.ball.vx = dirX * speed;
          state.ball.vy = dirY * speed;
          p.kickCooldownMs = KICK_COOLDOWN_MS;
        }
      }
      p.charging = false;
      p.chargeMs = 0;
    }

    return state;
  }

  /** Actually moves everyone back to kickoff positions and clears every per-player transient —
   *  including inputX/inputY. Without that reset, whatever direction a player was last holding
   *  before the goal reapplied at full acceleration the instant the freeze ended, regardless of
   *  where their thumb actually was by then — a real bug in the first version, not a latency
   *  artifact. Both sides restart from a neutral "not moving" state; the next real input (from
   *  wherever the stick currently is) is what takes over, exactly once it arrives. */
  private resetForKickoff(state: FootballState): void {
    state.ball.x = this.bounds.width / 2;
    state.ball.y = this.bounds.height / 2;
    state.ball.vx = 0;
    state.ball.vy = 0;
    for (const p of state.players) {
      const spawn = this.spawnFor(p.side);
      p.x = spawn.x; p.y = spawn.y; p.vx = 0; p.vy = 0;
      p.inputX = 0; p.inputY = 0;
      p.charging = false; p.chargeMs = 0; p.kickCooldownMs = 0;
    }
  }

  /** Goal already counted by the caller. Queues celebration (ball/players stay exactly where
   *  they were) then kickoff (resetForKickoff() actually runs at the START of this phase, so
   *  everyone is back in place for the whole of its freeze, not just at the end of it), then
   *  immediately promotes celebration into state.phase — without that, this tick's own
   *  serialize() would still report phase:null for one extra tick (50ms), since advancePhase()
   *  already ran at the top of this same tick, before the goal was even detected. */
  private queueGoalSequence(state: FootballState): void {
    state.phaseQueue = [
      { id: 'celebration', durationMs: CELEBRATION_MS, frozen: true },
      { id: 'kickoff', durationMs: KICKOFF_MS, frozen: true },
    ];
    this.advancePhase(state, 0);
  }

  /** Drains phaseQueue one entry at a time as each active phase's timer runs out. Generic on
   *  purpose — a future phase (offside review, a substitution) is just another entry with its own
   *  id/duration; this loop doesn't know or care what any particular id means, only kickoff's
   *  actual position-reset side effect is special-cased, by id, at the moment it becomes active. */
  private advancePhase(state: FootballState, deltaMs: number): void {
    if (!state.phase) {
      const next = state.phaseQueue.shift();
      if (next) {
        state.phase = { id: next.id, remainingMs: next.durationMs, frozen: next.frozen };
        if (state.phase.id === 'kickoff') this.resetForKickoff(state);
      }
      return;
    }

    state.phase.remainingMs -= deltaMs;
    if (state.phase.remainingMs <= 0) {
      state.phase = null;
      // Recurse once so a zero/negative-duration phase (or an empty queue) resolves within the
      // same tick instead of leaving a dangling one-tick gap with phase=null and nothing playing.
      this.advancePhase(state, 0);
    }
  }

  tick(state: FootballState, deltaMs: number, _bus: EventBusLike): FootballState {
    state.elapsedMs += deltaMs;

    for (const p of state.players) {
      if (p.charging) p.chargeMs = Math.min(CHARGE_MAX_MS, p.chargeMs + deltaMs);
      if (p.kickCooldownMs > 0) p.kickCooldownMs = Math.max(0, p.kickCooldownMs - deltaMs);
    }

    this.advancePhase(state, deltaMs);
    if (state.phase?.frozen) return state;

    const dt = deltaMs / 1000;
    const { width, height } = this.bounds;

    // ── Players: accelerate toward input direction, or decelerate to a stop ──
    for (const p of state.players) {
      const inputMag = Math.hypot(p.inputX, p.inputY);
      if (inputMag > 0.05) {
        const nx = p.inputX / inputMag, ny = p.inputY / inputMag;
        const maxSpeed = p.charging ? MAX_SPEED * CHARGE_MOVE_SPEED_FACTOR : MAX_SPEED;
        p.vx = moveToward(p.vx, nx * maxSpeed, ACCEL * dt);
        p.vy = moveToward(p.vy, ny * maxSpeed, ACCEL * dt);
      } else {
        [p.vx, p.vy] = decelerateToZero(p.vx, p.vy, FRICTION_DECEL * dt);
      }
      p.x = Math.max(PLAYER_RADIUS, Math.min(width - PLAYER_RADIUS, p.x + p.vx * dt));
      p.y = Math.max(PLAYER_RADIUS, Math.min(height - PLAYER_RADIUS, p.y + p.vy * dt));
    }

    // ── Player-player separation (simple push-apart, not a full physics solve) ──
    const [a, b] = state.players;
    if (a && b) {
      const dx = b.x - a.x, dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);
      const minDist = PLAYER_RADIUS * 2;
      if (dist > 0 && dist < minDist) {
        const overlap = (minDist - dist) / 2;
        const nx = dx / dist, ny = dy / dist;
        a.x -= nx * overlap; a.y -= ny * overlap;
        b.x += nx * overlap; b.y += ny * overlap;
      }
    }

    // ── Ball: friction, then integrate ──
    const ball = state.ball;
    [ball.vx, ball.vy] = decelerateToZero(ball.vx, ball.vy, BALL_LINEAR_DECEL * dt);
    ball.x += ball.vx * dt;
    ball.y += ball.vy * dt;

    // ── Top/bottom walls bounce ──
    if (ball.y < BALL_RADIUS) { ball.y = BALL_RADIUS; ball.vy = Math.abs(ball.vy) * WALL_RESTITUTION; }
    if (ball.y > height - BALL_RADIUS) { ball.y = height - BALL_RADIUS; ball.vy = -Math.abs(ball.vy) * WALL_RESTITUTION; }

    // ── Goal lines are the LEFT/RIGHT edges: score if inside the mouth, bounce like a wall otherwise ──
    const mouthMin = height / 2 - GOAL_MOUTH_WIDTH / 2;
    const mouthMax = height / 2 + GOAL_MOUTH_WIDTH / 2;
    const inMouth = ball.y > mouthMin && ball.y < mouthMax;

    if (ball.x < BALL_RADIUS) {
      if (inMouth) { state.score[1]++; this.queueGoalSequence(state); return state; }
      ball.x = BALL_RADIUS; ball.vx = Math.abs(ball.vx) * WALL_RESTITUTION;
    } else if (ball.x > width - BALL_RADIUS) {
      if (inMouth) { state.score[0]++; this.queueGoalSequence(state); return state; }
      ball.x = width - BALL_RADIUS; ball.vx = -Math.abs(ball.vx) * WALL_RESTITUTION;
    }

    // ── Dribbling: automatic, soft attach — never a rigid glue ──
    for (const p of state.players) {
      if (p.kickCooldownMs > 0) continue; // just kicked — let the ball actually leave
      const dx = ball.x - p.x, dy = ball.y - p.y;
      if (Math.hypot(dx, dy) > DRIBBLE_RANGE) continue;
      ball.vx += (p.vx - ball.vx) * DRIBBLE_FOLLOW_LERP;
      ball.vy += (p.vy - ball.vy) * DRIBBLE_FOLLOW_LERP;
      const targetX = p.x + p.facingX * (PLAYER_RADIUS + BALL_RADIUS + 2);
      const targetY = p.y + p.facingY * (PLAYER_RADIUS + BALL_RADIUS + 2);
      ball.x += (targetX - ball.x) * DRIBBLE_FOLLOW_LERP;
      ball.y += (targetY - ball.y) * DRIBBLE_FOLLOW_LERP;
    }

    return state;
  }

  serialize(state: FootballState, _forPlayerId?: string) {
    return {
      players: state.players.map((p) => ({
        id: p.id, side: p.side,
        x: Math.round(p.x), y: Math.round(p.y),
        facingX: Math.round(p.facingX * 100) / 100, facingY: Math.round(p.facingY * 100) / 100,
        chargeFraction: Math.round((p.chargeMs / CHARGE_MAX_MS) * 100) / 100,
      })),
      ball: {
        x: Math.round(state.ball.x), y: Math.round(state.ball.y),
        vx: Math.round(state.ball.vx), vy: Math.round(state.ball.vy),
      },
      score: state.score,
      timeRemainingMs: Math.max(0, this.matchDurationMs - state.elapsedMs),
      // Generic on purpose — a client that's never heard of a given phase id can still show SOME
      // reasonable fallback (frozen tells it whether to keep predicting movement or hold still),
      // rather than needing an update every time a new phase gets added server-side.
      phase: state.phase ? { id: state.phase.id, remainingMs: Math.max(0, Math.round(state.phase.remainingMs)), frozen: state.phase.frozen } : null,
    };
  }

  /**
   * Pure timer read — no lastTouchedBy tracking anywhere in this engine, on
   * purpose: any goal-line crossing inside the mouth already scored for the
   * right side mechanically in tick(), own goals included. This only decides
   * when the MATCH ends, by elapsed time, not who's ahead mid-match.
   */
  checkGameOver(state: FootballState): GameOverResult | null {
    if (state.elapsedMs < this.matchDurationMs) return null;
    const [s0, s1] = state.score;
    if (s0 === s1) return { winner: null, reason: 'draw' };
    const winnerSide = s0 > s1 ? 0 : 1;
    const winner = state.players.find((p) => p.side === winnerSide)?.id ?? null;
    return { winner, reason: 'full_time' };
  }
}
