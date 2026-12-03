/**
 * Extends the existing shared src/lib/Eventbus.ts instead of duplicating
 * it — inherits subscribe/unSubscribe/event storage as-is, no
 * reimplementation. Missed this the first time; src/lib/Eventbus.ts
 * already existed and already did the core job.
 *
 * Two things this subclass adds, both genuine gaps in the base class for
 * this use case, not stylistic preference:
 *
 * 1. dispatch() is overridden to drop the base class's per-dispatch
 *    console.log. Fine for the base class's original use (the hosted
 *    matchmaking REST bridge — submit-group, start-match, rebalance;
 *    rare, one-off request/response calls) — wrong here, since a
 *    real-time room's tick loop can emit dozens of times a second, and
 *    logging every one would flood the console for zero benefit.
 * 2. clear() — the base class only offers per-event unSubscribe, nothing
 *    to drop every listener at once. Needed so GameRoomRuntime can
 *    release every subscriber's closure when a room ends, instead of
 *    leaking them for as long as anything still references the bus.
 *
 * Room-scoped, not a singleton — each GameRoomRuntime owns its own
 * instance (`new EventBus()`), same reasoning as before: a shared
 * instance would let a listener meant for one match observe another
 * match's events just because both used the same `type` string. The
 * base class's own default export (src/lib/socket/eventbus.ts) IS a
 * singleton, deliberately, for its one cross-cutting purpose (the
 * hosted matchmaking REST bridge) — different job, correctly stays a
 * singleton, untouched by any of this.
 */

import Eventbus from '../../../Eventbus';

export interface GameEvent {
  type: string;
  [key: string]: unknown;
}

export type GameEventHandler = (event: GameEvent) => void;

export class EventBus extends Eventbus {
  /** Override — see class docstring, point 1. */
  dispatch(eventName: string, ...payload: any[]): void {
    (this.event[eventName] ?? []).forEach(cb => cb(...payload));
  }

  /** Thin adapter over the inherited subscribe(), returns an unsubscribe
   *  function instead of requiring the caller to hold the handler
   *  reference for a manual unSubscribe() call later. */
  on(type: string, handler: GameEventHandler): () => void {
    this.subscribe(type, handler);
    return () => this.unSubscribe(type, handler);
  }

  once(type: string, handler: GameEventHandler): void {
    const wrapped = (event: GameEvent) => {
      this.unSubscribe(type, wrapped);
      handler(event);
    };
    this.subscribe(type, wrapped);
  }

  /** Thin adapter over the (overridden) dispatch(). */
  emit(event: GameEvent): void {
    this.dispatch(event.type, event);
  }

  /** See class docstring, point 2. */
  clear(): void {
    this.event = {};
  }
}

/**
 * Platform-scoped singleton — analytics, ops dashboards, billing usage
 * tracking subscribe HERE, never to a room's own bus. Nothing in
 * GameRoomRuntime or any engine should import this — engines only ever
 * see the room-scoped instance passed into processInput/tick.
 */
export const platformBus = new EventBus();