/**
 * ArcheryEventBus — decouples input controllers from game logic.
 * Controllers fire events; the scene listens and reacts.
 * Developers can build custom controllers by emitting these events.
 */

export interface ArcheryControlEvents {
  /** Fired continuously while aiming — normalised offset from center (-1..1 each axis) */
  'archery:aim':   { aimNorm: { x: number; y: number } };
  /** Fired while pulling — 0 (no pull) to 1 (full draw) */
  'archery:pull':  { power: number };
  /** Fired on release — triggers the shot */
  'archery:shoot': { aimNorm: { x: number; y: number }; power: number };
}

type Listener<T> = (data: T) => void;

export class ArcheryEventBus {
  private listeners: { [K in keyof ArcheryControlEvents]?: Listener<ArcheryControlEvents[K]>[] } = {};

  on<K extends keyof ArcheryControlEvents>(event: K, cb: Listener<ArcheryControlEvents[K]>) {
    (this.listeners[event] ??= [] as any).push(cb);
  }

  off<K extends keyof ArcheryControlEvents>(event: K, cb: Listener<ArcheryControlEvents[K]>) {
    this.listeners[event] = (this.listeners[event] ?? []).filter(l => l !== cb) as any;
  }

  emit<K extends keyof ArcheryControlEvents>(event: K, data: ArcheryControlEvents[K]) {
    (this.listeners[event] ?? []).forEach(cb => (cb as Listener<ArcheryControlEvents[K]>)(data));
  }
}
