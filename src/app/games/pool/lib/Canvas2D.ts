import { Vec2 } from './physics';
import { GAME_W, GAME_H } from './constants';

export interface ICanvas2D {
  canvas: HTMLCanvasElement;
  clear(): void;
  drawImage(sprite: HTMLImageElement, position?: Vec2, rotation?: number, scale?: number, origin?: Vec2): void;
  drawText(text: string, position?: Vec2, origin?: Vec2, color?: string, textAlign?: string, fontname?: string, fontsize?: string): void;
}

export function makeCanvas2D(canvas: HTMLCanvasElement): ICanvas2D {
  const ctx = canvas.getContext('2d')!;

  function scale() {
    return { x: canvas.width / GAME_W, y: canvas.height / GAME_H };
  }

  return {
    get canvas() { return canvas; },

    clear() { ctx.clearRect(0, 0, canvas.width, canvas.height); },

    drawImage(sprite, pos = { x: 0, y: 0 }, rot = 0, sc = 1, origin = { x: 0, y: 0 }) {
      const s = scale();
      ctx.save();
      ctx.scale(s.x, s.y);
      ctx.translate(pos.x, pos.y);
      ctx.rotate(rot);
      ctx.drawImage(sprite, 0, 0, sprite.width, sprite.height,
        -origin.x * sc, -origin.y * sc, sprite.width * sc, sprite.height * sc);
      ctx.restore();
    },

    drawText(text, pos = { x: 0, y: 0 }, origin = { x: 0, y: 0 }, color = '#000', align = 'left', font = 'sans-serif', size = '20px') {
      const s = scale();
      ctx.save();
      ctx.scale(s.x, s.y);
      ctx.translate(pos.x - origin.x, pos.y - origin.y);
      ctx.textBaseline = 'top';
      ctx.font         = `${size} ${font}`;
      ctx.fillStyle    = color;
      ctx.textAlign    = align as CanvasTextAlign;
      ctx.fillText(String(text), 0, 0);
      ctx.restore();
    },
  };
}
