/**
 * MouseController — default desktop controller.
 * Mouse move = aim, W/S keys = power, left click = shoot.
 * Fires pool:aim, pool:power, pool:shoot, pool:placeBall onto the bus.
 */
'use client';
import { useEffect, useRef } from 'react';
import { useBus } from '../PoolControllerContext';

const MAX_POWER = 75;

export function MouseController({ canvas }: { canvas: HTMLCanvasElement | null }) {
  const bus   = useBus();
  const power = useRef(0);

  useEffect(() => {
    if (!canvas) return;

    const toGame = (ex: number, ey: number) => {
      const r = canvas.getBoundingClientRect();
      return { x: (ex - r.left) / r.width * canvas.width, y: (ey - r.top) / r.height * canvas.height };
    };

    const onMove  = (e: MouseEvent) => {
      const p = toGame(e.clientX, e.clientY);
      bus.emit('pool:aim', { rotation: Math.atan2(p.y - canvas.height / 2, p.x - canvas.width / 2) });
    };
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0) return;
      if (power.current > 0) {
        bus.emit('pool:shoot', {});
        power.current = 0;
      } else {
        // ball-in-hand placement
        const p = toGame(e.clientX, e.clientY);
        bus.emit('pool:placeBall', p);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'KeyW' && power.current < MAX_POWER) {
        power.current = Math.min(MAX_POWER, power.current + 1.2);
        bus.emit('pool:power', { power: power.current });
      } else if (e.code === 'KeyS' && power.current > 0) {
        power.current = Math.max(0, power.current - 1.2);
        bus.emit('pool:power', { power: power.current });
      }
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('click',     onClick);
    document.addEventListener('keydown',   onKeyDown);
    return () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('click',     onClick);
      document.removeEventListener('keydown',   onKeyDown);
    };
  }, [canvas, bus]);

  return null; // no UI
}
