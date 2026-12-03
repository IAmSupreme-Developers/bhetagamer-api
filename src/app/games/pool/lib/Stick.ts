import { Vec2, vec, vecCopy } from './physics';
import { ICanvas2D } from './Canvas2D';
import { Sprites, Sounds } from './Assets';
import { KeyboardState, MouseState } from './Input';

const ORIGIN_X_DEFAULT = 970;
const ORIGIN_Y         = 11;
const ORIGIN_X_SHOT    = 950;
const MAX_POWER        = 75;

export class Stick {
  pos:      Vec2;
  originX = ORIGIN_X_DEFAULT;
  rotation = 0;
  power    = 0;
  visible  = true;
  shooting = false;
  trackMouse = true;
  lastShot: { power: number; rotation: number } = { power: 0, rotation: 0 };
  private _hideTimer = 0;

  constructor(startPos: Vec2, private sprites: Sprites, private sounds: Sounds) {
    this.pos = vecCopy(startPos);
  }

  /** Handle keyboard power + mouse rotation + click-to-shoot.
   *  Calls onShoot() once when the player fires. */
  handleInput(
    kb: KeyboardState,
    mouse: MouseState,
    onShoot: () => void,
  ) {
    if (this.shooting) return;

    // Power
    if (kb.down(87 /* W */)) {
      if (this.power < MAX_POWER) { this.originX += 2; this.power += 1.2; }
    } else if (kb.down(83 /* S */)) {
      if (this.power > 0) { this.originX -= 2; this.power -= 1.2; }
    }

    // Shoot on left-click (only once — guarded by this.shooting)
    if (this.power > 0 && mouse.left.down) {
      onShoot();
      return;
    }

    // Aim
    if (this.trackMouse) {
      this.rotation = Math.atan2(mouse.position.y - this.pos.y, mouse.position.x - this.pos.x);
    }
  }

  /** Fire the cue ball. */
  fire(whiteBallShoot: (power: number, angle: number) => void, soundOn: boolean) {
    if (soundOn) {
      const s = this.sounds.strike.cloneNode(true) as HTMLAudioElement;
      s.volume = Math.min(1, this.power / 10);
      s.play();
    }
    whiteBallShoot(this.power, this.rotation);
    this.lastShot = { power: this.power, rotation: this.rotation };
    this.shooting = true;
    this.originX  = ORIGIN_X_SHOT;
    clearTimeout(this._hideTimer);
    this._hideTimer = setTimeout(() => { this.visible = false; }, 500) as any;
  }

  /** Called each frame — hides stick once white ball stops after shot. */
  update(whiteBallMoving: boolean) {
    if (this.shooting && !whiteBallMoving) {
      // Turn is over — stick will be re-shown by nextTurn()
    }
  }

  /** Reset for next turn. */
  resetTo(pos: Vec2) {
    clearTimeout(this._hideTimer);
    this.pos       = vecCopy(pos);
    this.originX   = ORIGIN_X_DEFAULT;
    this.power     = 0;
    this.shooting  = false;
    this.visible   = true;
    this.trackMouse = true;
  }

  draw(c: ICanvas2D) {
    if (!this.visible) return;
    c.drawImage(this.sprites.stick, this.pos, this.rotation, 1, vec(this.originX, ORIGIN_Y) as any);
  }
}
