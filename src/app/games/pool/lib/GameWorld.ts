/**
 * GameWorld — owns all game objects and the per-frame update loop.
 * Delegates physics to physics.ts, rules to rules.ts.
 */
import { vec, vecCopy, resolveBallCollision, isInPocket, isOutsideBorder, isValidPlacement } from './physics';
import { GAME_W, GAME_H, BORDER, INITIAL_BALL_POSITIONS } from './constants';
import { Ball } from './Ball';
import { Stick } from './Stick';
import { Sprites, Sounds } from './Assets';
import { ICanvas2D } from './Canvas2D';
import { KeyboardState, MouseState } from './Input';
import {
  TurnState, PlayerState,
  newTurnState, newPlayerState,
  recordFirstHit, handlePocket, resolveTurn,
  TurnOutcome,
} from './rules';

const WHITE_START = vec(413, 413);
const BLACK_START = vec(1090, 413);

const RED_STARTS = [
  vec(1056,433), vec(1090,374), vec(1126,393),
  vec(1126,472), vec(1162,335), vec(1162,374), vec(1162,452),
];
const YELLOW_STARTS = [
  vec(1022,413), vec(1056,393), vec(1090,452),
  vec(1126,354), vec(1126,433), vec(1162,413), vec(1162,491),
];

export interface BallState {
  index:   number;
  x:       number;
  y:       number;
  visible: boolean;
  inHole:  boolean;
  color:   string;
}

export interface GameSnapshot {
  balls:   Array<{ x: number; y: number; inHole: boolean; visible: boolean }>;
  players: [PlayerState, PlayerState];
  turn:    0 | 1;
  turnState: TurnState;
}

export class GameWorld {
  readonly white:   Ball;
  readonly black:   Ball;
  readonly reds:    Ball[];
  readonly yellows: Ball[];
  readonly balls:   Ball[];   // all balls in draw/update order
  readonly stick:   Stick;

  players:   [PlayerState, PlayerState] = [newPlayerState(), newPlayerState()];
  turn:      0 | 1 = 0;
  turnState: TurnState = newTurnState();

  /** Set to true once a shot is fired; cleared when balls stop */
  shotInProgress = false;
  /** Last turn outcome — set when balls stop, read by multiplayer client */
  lastOutcome: TurnOutcome | null = null;

  constructor(private sprites: Sprites, private sounds: Sounds) {
    this.reds    = RED_STARTS.map(p    => new Ball(p, 'red',    sprites));
    this.yellows = YELLOW_STARTS.map(p => new Ball(p, 'yellow', sprites));
    this.white   = new Ball(WHITE_START, 'white', sprites);
    this.black   = new Ball(BLACK_START, 'black', sprites);

    this.balls = [
      this.yellows[0], this.yellows[1], this.reds[0], this.reds[1],
      this.black,
      this.yellows[2], this.yellows[3], this.reds[2], this.yellows[4],
      this.reds[3],    this.reds[4],    this.reds[5], this.yellows[5],
      this.reds[6],    this.yellows[6],
      this.white,
    ];

    this.stick = new Stick(WHITE_START, sprites, sounds);
  }

  // ── Queries ────────────────────────────────────────────────────────────────

  ballsMoving(): boolean { return this.balls.some(b => b.moving); }

  groupBalls(color: 'red' | 'yellow'): Ball[] {
    return color === 'red' ? this.reds : this.yellows;
  }

  remainingInGroup(color: 'red' | 'yellow'): number {
    return this.groupBalls(color).filter(b => !b.inHole).length;
  }

  /** Serialisable ball states — used for multiplayer shot payloads */
  getBallStates(): BallState[] {
    return this.balls.map((b, i) => ({
      index: i, x: b.pos.x, y: b.pos.y,
      visible: b.inHole ? false : b.visible, // inHole is authoritative — visible lags 150ms
      inHole: b.inHole, color: b.color,
    }));
  }

  /**
   * Update ball positions only, for rendering an in-progress trajectory
   * replay. Unlike applyBallStates(), this does NOT reset vel/moving/turn
   * state — it's called every replay frame and must stay cheap, and the
   * authoritative reset happens once at the end via applyBallStates().
   */
  setBallPositions(positions: { index: number; x: number; y: number }[]) {
    positions.forEach(p => {
      const b = this.balls[p.index];
      if (b) b.pos = vec(p.x, p.y);
    });
  }

  /** Restore ball positions from a server-provided BallState array */
  applyBallStates(states: BallState[]) {
    states.forEach(s => {
      const b = this.balls[s.index];
      if (!b) return;
      b.bumpGen();
      b.pos     = vec(s.x, s.y);
      b.inHole  = s.inHole;
      b.visible = s.visible;
      b.vel     = vec(0, 0);
      b.moving  = false;
    });
    // Reset turn state so previous turn's foul flag doesn't bleed into next turn
    this.turnState      = newTurnState();
    this.shotInProgress = false;
    this.stick.resetTo(this.white.pos);
  }

  /** The authoritative initial ball states the server sends on game:started */
  static initialBallStates(): BallState[] {
    const colors = [
      'yellow','yellow','yellow','yellow','yellow','yellow','yellow',
      'red','red','red','red','red','red','red',
      'black','white',
    ];
    return INITIAL_BALL_POSITIONS.map((p, i) => ({
      index: i, x: p.x, y: p.y, visible: true, inHole: false, color: colors[i],
    }));
  }

  // ── Input ──────────────────────────────────────────────────────────────────

  /** Handle stick input for human player. */
  handleHumanInput(kb: KeyboardState, mouse: MouseState) {
    if (this.shotInProgress) return;
    this.stick.handleInput(kb, mouse, () => this.fireShot());
  }

  /** Handle ball-in-hand placement (after foul). */
  handleBallInHand(mouse: MouseState) {
    const pos = { x: mouse.position.x, y: mouse.position.y };
    const others = this.balls
      .filter(b => b !== this.white)
      .map(b => ({ x: b.pos.x, y: b.pos.y, inHole: b.inHole, isWhite: false }));

    if (!mouse.left.down) {
      // Follow mouse
      this.white.pos = pos;
      this.white.visible = true;
    } else if (isValidPlacement(pos, others)) {
      // Place ball
      this.white.pos    = { ...pos };
      this.white.inHole = false;
      this.white.visible = true;
      this.stick.resetTo(this.white.pos);
      return true; // placement confirmed
    }
    return false;
  }

  // ── Shot ───────────────────────────────────────────────────────────────────

  fireShot() {
    this.stick.fire((power, angle) => this.white.shoot(power, angle), true);
    this.shotInProgress = true;
  }

  fireAIShot(power: number, rotation: number) {
    this.stick.rotation = rotation;
    this.stick.power    = power;
    this.stick.fire((p, a) => this.white.shoot(p, a), false);
    this.shotInProgress = true;
  }

  // ── Per-frame update ───────────────────────────────────────────────────────

  /**
   * Update one frame.
   * Returns a TurnOutcome when the turn ends (balls stopped), null otherwise.
   */
  update(soundOn: boolean, simulate = false): TurnOutcome | null {
    if (!this.shotInProgress) return null;

    for (let i = 0; i < this.balls.length; i++) {
      for (let j = i + 1; j < this.balls.length; j++) {
        const a = this.balls[i], b = this.balls[j];
        if (a.inHole || b.inHole) continue;
        if (!a.moving && !b.moving) continue;
        const collided = resolveBallCollision(a.pos, a.vel, b.pos, b.vel);
        if (collided) {
          a.moving = true; b.moving = true;
          if (this.turnState.firstHitColor === null) {
            const hitColor = a.color === 'white' ? b.color : a.color;
            recordFirstHit(this.turnState, this.players[this.turn], hitColor);
          }
          if (soundOn && !simulate) this.playCollideSound(a, b);
        }
      }
    }

    for (const ball of this.balls) {
      const event = ball.step();
      if (event === 'pocket') {
        const cur   = this.players[this.turn];
        const other = this.players[(this.turn + 1) % 2 as 0 | 1];
        handlePocket(this.turnState, cur, other, ball.color);
      }
    }

    if (!this.ballsMoving()) {
      return this.endTurn(simulate);
    }

    return null;
  }

  private endTurn(simulate = false): TurnOutcome {
    const outcome = resolveTurn(this.turnState, this.turn, this.players);
    this.lastOutcome = outcome;

    if (outcome.foul && !simulate) {
      console.warn('[pool:foul]', {
        firstHitColor:  this.turnState.firstHitColor,
        pocketedColors: this.turnState.pocketedColors,
        myColor:        this.players[this.turn].color,
        myScore:        this.players[this.turn].matchScore,
        turn:           this.turn,
        switchTurn:     outcome.switchTurn,
        ballInHand:     outcome.switchTurn, // opponent gets ball in hand on foul
      });
    }

    if (outcome.gameWon) {
      this.players[0].matchScore = 0; this.players[0].color = null;
      this.players[1].matchScore = 0; this.players[1].color = null;
      if (!simulate) setTimeout(() => this.resetBalls(), 1000);
      else this.resetBalls();
    } else {
      if (outcome.switchTurn) this.turn = (this.turn + 1) % 2 as 0 | 1;
    }

    this.shotInProgress = false;
    this.turnState = newTurnState();
    return outcome;
  }

  private playCollideSound(a: Ball, b: Ball) {
    const power = (Math.abs(a.vel.x) + Math.abs(a.vel.y) + Math.abs(b.vel.x) + Math.abs(b.vel.y)) * 0.00482;
    const snd = this.sounds.ballsCollide.cloneNode(true) as HTMLAudioElement;
    snd.volume = Math.min(1, power / 20);
    snd.play();
  }

  // ── State management (for AI simulation) ──────────────────────────────────

  snapshot(): GameSnapshot {
    return {
      balls:   this.balls.map(b => ({ x: b.pos.x, y: b.pos.y, inHole: b.inHole, visible: b.visible })),
      players: [{ ...this.players[0] }, { ...this.players[1] }],
      turn:    this.turn,
      turnState: { ...this.turnState, pocketedColors: [...this.turnState.pocketedColors] },
    };
  }

  restore(snap: GameSnapshot) {
    snap.balls.forEach((s, i) => {
      this.balls[i].bumpGen(); // invalidate any pending hide-timeouts
      this.balls[i].pos     = vec(s.x, s.y);
      this.balls[i].inHole  = s.inHole;
      this.balls[i].visible = s.visible;
      this.balls[i].vel     = vec(0, 0);
      this.balls[i].moving  = false;
    });
    this.players  = [{ ...snap.players[0] }, { ...snap.players[1] }];
    this.turn     = snap.turn;
    this.turnState = { ...snap.turnState, pocketedColors: [...snap.turnState.pocketedColors] };
    this.stick.resetTo(this.white.pos);
    this.shotInProgress = false;
  }

  resetBalls() {
    this.balls.forEach(b => b.reset());
    this.stick.resetTo(this.white.pos);
    this.shotInProgress = false;
    this.turnState = newTurnState();
  }

  // ── Rendering ──────────────────────────────────────────────────────────────

  draw(c: ICanvas2D, p1name = 'PLAYER 1', p2name = 'PLAYER 2') {
    c.drawImage(this.sprites.background);
    this.drawScores(c, p1name, p2name);
    this.balls.forEach(b => b.draw(c));
    this.stick.draw(c);
  }

  private drawScores(c: ICanvas2D, p1name = 'PLAYER 1', p2name = 'PLAYER 2') {
    const gw = GAME_W, gh = GAME_H;
    c.drawText(`${this.turn === 0 ? p1name : p2name}`, vec(gw / 2 + 40, 200) as any, vec(150, 0) as any, '#096834', 'left', 'Impact', '70px');

    // Total scores
    c.drawText(String(this.players[0].totalScore), vec(gw / 2 - 75, gh / 2 - 45) as any, vec(47, 82) as any, '#096834', 'left', 'Impact', '200px');
    c.drawText(String(this.players[1].totalScore), vec(gw / 2 + 75, gh / 2 - 45) as any, vec(47, 82) as any, '#096834', 'left', 'Impact', '200px');

    // Match score lines + player name beside them
    for (let i = 0; i < 2; i++) {
      const p = this.players[i];
      const name = i === 0 ? p1name : p2name;
      const baseX = i === 0 ? gw / 2 - 280 : gw / 2 + 230;
      // Name label
      c.drawText(name, vec(baseX, 88) as any, vec(0, 0) as any, '#ccc', 'left', 'Arial', '16px');
      for (let j = 0; j < p.matchScore; j++) {
        c.drawText('I', vec(baseX + j * 15, 108) as any, vec(47, 82) as any, p.color ?? '#fff', 'left', 'Arial', '20px');
      }
    }
  }
}
