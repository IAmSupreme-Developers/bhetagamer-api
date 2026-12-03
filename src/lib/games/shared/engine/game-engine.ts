/**
 * The engine contract every game implements — Connect4, Pool, and any
 * future real-time game alike. Pacing-agnostic on purpose: GameRoomRuntime
 * (game-room-runtime.ts) is the ONE runtime that hosts any engine
 * regardless of pacing, branching only on the `pacing` field below. See
 * docs/5/06-game-engine-contract.md for the full design writeup,
 * docs/5/08-pool-resolution-phase-proof.md for why 'resolution-phase' and
 * 'turn-based' turned out to need the exact same runtime path.
 *
 * This file belongs in shared/engine/, not shared/realtime/ — it isn't
 * realtime-specific, and nesting it under realtime/ would become
 * misleading the moment a turn-based game (Connect4 is the first
 * planned migration) adopts it.
 */

export type Pacing = 'turn-based' | 'resolution-phase' | 'realtime';

export interface GameOverResult {
  winner: string | string[] | null;
  reason: string;
}

export interface GameEngine<TState = unknown, TInput = unknown, TConfig = unknown> {
  readonly pacing: Pacing;

  /** Called once, when the room's roster is finalized. groups mirrors
   *  GameRoom.groups: outer array = sides, inner array = teammates.
   *  Already the exact shape GroupMatchmaker produces — 1v1, MvN, and
   *  team games all fit without this contract needing to know which. */
  initialize(groups: string[][], config: TConfig): TState;

  /** The only place game rules live. playerId is already authorized in
   *  this room — session-auth handled that before this is ever called.
   *  This only decides whether the ACTION is legal. Emit events on `bus`
   *  for anything another layer might care about, rather than returning
   *  a side-channel of "things that happened." */
  processInput(state: TState, playerId: string, input: TInput, bus: EventBusLike): TState;

  /** Optional — only meaningful for pacing: 'realtime'. Called once per
   *  tick, after buffered inputs are applied, for anything time-based
   *  that isn't a direct response to input (physics integration,
   *  cooldowns). Turn-based/resolution-phase engines simply omit this. */
  tick?(state: TState, deltaMs: number, bus: EventBusLike): TState;

  /** What actually goes over the wire. forPlayerId lets an engine hide
   *  server-only secrets per-recipient if it needs to (hidden cards, fog
   *  of war) — omit the param and return the same thing for everyone if
   *  it doesn't need that. */
  serialize(state: TState, forPlayerId?: string): unknown;

  /** Called by the runtime after every processInput/tick. Pure function
   *  — read state, return a result or null. Never mutates, no side
   *  effects; ENDING the match is the runtime's job, not the engine's. */
  checkGameOver(state: TState): GameOverResult | null;

  /** Optional. Mirrors today's per-game onReconnectExtra pattern
   *  (Connect4's {color, rows, cols}, Checkers' {color}), now part of
   *  the formal contract instead of a callback threaded by hand through
   *  registerBaseHandlers. */
  getReconnectPayload?(state: TState, playerId: string): unknown;

  /** Optional plausibility gate, called BEFORE processInput. Return
   *  false and the runtime drops the input silently. Realtime engines
   *  should almost always define this — see docs/5/03's server-authority
   *  rule: the shape check (is this a legal-looking packet from an
   *  authorized player) already happened before this; this is the
   *  physics/rules-plausibility check (is this a legal-looking ACTION). */
  validateInput?(state: TState, playerId: string, input: TInput): boolean;
}

/** Minimal shape GameEngine implementations depend on — avoids a
 *  circular import between this file and event-bus.ts. The real
 *  EventBus class (event-bus.ts) satisfies this. */
export interface EventBusLike {
  emit(event: { type: string; [key: string]: unknown }): void;
}