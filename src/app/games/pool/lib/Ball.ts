import { Vec2, vec, vecCopy, stepBall } from './physics';
import { BallColor } from './constants';
import { ICanvas2D } from './Canvas2D';
import { Sprites } from './Assets';

export class Ball {
  pos: Vec2;
  vel: Vec2 = vec(0, 0);
  moving  = false;
  inHole  = false;
  visible = true;
  sprite: HTMLImageElement;
  private _gen = 0;
  /** Invalidate any pending async hide-timeouts (call on reset/restore). */
  bumpGen() { this._gen++; }
  readonly color: BallColor;

  constructor(
    public readonly initPos: Vec2,
    color: BallColor,
    sprites: Sprites,
  ) {
    this.color  = color;
    this.pos    = vecCopy(initPos);
    this.sprite = Ball.spriteFor(color, sprites);
  }

  private static spriteFor(color: BallColor, s: Sprites): HTMLImageElement {
    if (color === 'red')    return s.redBall;
    if (color === 'yellow') return s.yellowBall;
    if (color === 'black')  return s.blackBall;
    return s.ball;
  }

  shoot(power: number, angle: number) {
    if (power <= 0) return;
    this.vel     = vec(100 * Math.cos(angle) * power, 100 * Math.sin(angle) * power);
    this.moving  = true;
    this.inHole  = false;
  }

  /** Step physics. Returns 'pocket' if ball entered a pocket this frame. */
  step(): 'pocket' | null {
    if (!this.moving || this.inHole) return null;

    const { newPos, newVel, event } = stepBall(this.pos, this.vel, this.moving);

    this.pos = newPos;
    this.vel = newVel;

    if (event === 'pocket') {
      this.moving  = false;
      this.inHole  = true;
      const gen = ++this._gen;
      setTimeout(() => { if (this._gen === gen) this.visible = false; }, 150);
      return 'pocket';
    }

    // Stop when slow enough
    if (Math.abs(this.vel.x) < 1 && Math.abs(this.vel.y) < 1) {
      this.vel    = vec(0, 0);
      this.moving = false;
    }

    return null;
  }

  reset() {
    this.bumpGen();
    this.pos     = vecCopy(this.initPos);
    this.vel     = vec(0, 0);
    this.moving  = false;
    this.inHole  = false;
    this.visible = true;
  }

  /** Move off-screen permanently (after pocketed) */
  remove() {
    this.bumpGen();
    this.pos     = vec(0, 900);
    this.visible = false;
    this.inHole  = true;
    this.moving  = false;
  }

  draw(c: ICanvas2D) {
    if (!this.visible) return;
    c.drawImage(this.sprite, this.pos, 0, 1, vec(25, 25) as any);
  }
}
