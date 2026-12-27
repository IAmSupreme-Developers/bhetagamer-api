/**
 * Ending a running match from outside the game (POST /v1/rooms/:roomId/abort, called by the tenant's backend).
 *
 * This file does not know how any game ends. Each game registers one hook from its own socket handler, the same way it
 * registers its webhook record (games/shared/session.ts): the hook stops that game's own timers, ends the room, tells
 * the players over the socket and reports `game.ended` with `reason: 'cancelled'`. A game that registers nothing cannot
 * be aborted and the route answers 400 for it.
 *
 * The registry sits on globalThis because the route (Next) and the socket handlers (custom server) can be loaded as
 * separate module copies, and a plain module-level Map would then be empty on the route's side.
 */

export interface AbortInfo {
  /** Free text from the tenant, e.g. "unrecognized_start". Already trimmed and length-limited by the route. */
  reason: string;
}

export type AbortHook = (roomId: string, info: AbortInfo) => void;

const g = globalThis as unknown as { __abortHooks?: Map<string, AbortHook> };
const hooks = (g.__abortHooks ??= new Map<string, AbortHook>());

export function registerAbortHook(game: string, hook: AbortHook): void {
  hooks.set(game, hook);
}

export function getAbortHook(game: string): AbortHook | undefined {
  return hooks.get(game);
}

/** Longest `reason` kept. The reason is stored on the session result and sent in a webhook, so it is bounded. */
export const MAX_ABORT_REASON = 200;
