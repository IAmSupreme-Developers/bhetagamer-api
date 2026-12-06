import type { ArcheryEvent, ArcheryState, ArcheryStatus, MatchResult, RejectReason, ShotInput } from './types';
import { applyReady, applyShot, applyTimeout, createMatch, fromWire, removePlayer, status, toWire } from './match';

export type ActionResult = { ok: true; events: ArcheryEvent[] } | { ok: false; reason: RejectReason };

/** A small stateful wrapper (chess.js style). The pure functions in match.ts do the work. */
export class Archery {
  state: ArcheryState;
  constructor(state: ArcheryState) { this.state = state; }

  static create(players: [string, string], opts: { seed: number; nowMs: number; config?: unknown }): { game: Archery; events: ArcheryEvent[] } {
    const r = createMatch(players, opts);
    if (!r.ok) throw new RangeError('archery: bad players, seed or time (' + r.reason + ')');
    return { game: new Archery(r.state), events: r.events };
  }
  static fromWire(x: unknown): Archery | null {
    const s = fromWire(x);
    return s ? new Archery(s) : null;
  }

  private take(r: MatchResult): ActionResult {
    if (!r.ok) return r;
    this.state = r.state;
    return { ok: true, events: r.events };
  }
  ready(playerId: string, nowMs: number): ActionResult { return this.take(applyReady(this.state, playerId, nowMs)); }
  shoot(playerId: string, input: ShotInput, ctx: { nowMs: number; secretSeed: number }): ActionResult {
    return this.take(applyShot(this.state, playerId, input, ctx));
  }
  timeout(kind: 'ready' | 'shot', nowMs: number): ActionResult { return this.take(applyTimeout(this.state, kind, nowMs)); }
  remove(playerId: string): ActionResult { return this.take(removePlayer(this.state, playerId)); }
  status(): ArcheryStatus { return status(this.state); }
  toWire(): ArcheryState { return toWire(this.state); }
}
