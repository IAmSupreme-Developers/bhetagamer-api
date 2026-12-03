/**
 * PoolEventBus — decouples input controllers from game logic.
 * Controllers fire events; the game listens and reacts.
 */

export interface PoolControlEvents {
  'pool:aim':       { rotation: number };           // cue angle in radians
  'pool:power':     { power: number };              // 0–75
  'pool:shoot':     {};                             // fire the shot
  'pool:placeBall': { x: number; y: number };       // ball-in-hand placement
}

type Listener<T> = (data: T) => void;

export class PoolEventBus {
  private listeners: { [K in keyof PoolControlEvents]?: Listener<PoolControlEvents[K]>[] } = {};

  on<K extends keyof PoolControlEvents>(event: K, cb: Listener<PoolControlEvents[K]>) {
    (this.listeners[event] ??= [] as any).push(cb);
  }

  off<K extends keyof PoolControlEvents>(event: K, cb: Listener<PoolControlEvents[K]>) {
    this.listeners[event] = (this.listeners[event] ?? []).filter(l => l !== cb) as any;
  }

  emit<K extends keyof PoolControlEvents>(event: K, data: PoolControlEvents[K]) {
    (this.listeners[event] ?? []).forEach(cb => (cb as Listener<PoolControlEvents[K]>)(data));
  }
}
