/**
 * actions.ts: how the socket handlers drive @beta-gamer/archery.
 *
 * Pure functions, no sockets, no timers, no clock: the handler passes `nowMs` and a fresh `secretSeed`, and owns the timers.
 * gameData is plain JSON (the package's own state), so Redis rehydrate needs no revive step.
 */
import {
  RULES_VERSION, applyReady, applyShot, applyTimeout, buildMatchRecord, compactState, createMatch, fromWire, removePlayer, status, toWire,
} from '@beta-gamer/archery';
import type { ArcheryAction, ArcheryEvent, ArcheryState, ArcheryStatus, RejectReason, ShotInput } from '@beta-gamer/archery';

export type ActionOutcome =
  | { ok: true; state: ArcheryState; events: ArcheryEvent[] }
  | { ok: false; reason: RejectReason | 'bad_payload' };

export const REJECT_TEXT: Record<string, string> = {
  game_over: 'Game is over',
  not_your_turn: 'Not your turn',
  wrong_phase: 'Not allowed right now',
  too_early: 'Too early: wait for the pause to finish',
  bad_input: 'Invalid shot',
  bad_equipment: 'Unknown bow or arrow',
  draw_too_low: 'Draw too low',
  bad_payload: 'Invalid request',
};

/** Start a match for exactly two players. `overrides` is the tenant's gameRules (clamped by the package). */
export function startArchery(playerIds: string[], overrides: unknown, nowMs: number, seed: number): ArcheryState | null {
  if (playerIds.length !== 2) return null;
  const r = createMatch([playerIds[0]!, playerIds[1]!], { seed, nowMs, config: overrides });
  return r.ok ? r.state : null;
}

export function scoresOf(state: ArcheryState): Record<string, number> {
  return { [state.players[0]]: state.scores[0], [state.players[1]]: state.scores[1] };
}

/** What a client (player or viewer) receives: the whole state is safe to share (no secret seed exists before a shot). */
export function viewOf(state: ArcheryState): { state: ArcheryState; rules: ArcheryState['config']; totals: Record<string, number>; status: ArcheryStatus; rulesVersion: string } {
  return { state: toWire(state), rules: state.config, totals: scoresOf(state), status: status(state), rulesVersion: RULES_VERSION };
}

export function revive(raw: unknown): ArcheryState | null { return fromWire(raw); }

export function readyAction(state: ArcheryState, playerId: string, nowMs: number): ActionOutcome {
  return applyReady(state, playerId, nowMs);
}

function num(v: unknown): number { return typeof v === 'number' ? v : NaN; }

/** Parse a client's shot payload. Only the inputs are read; anything else the client sends is ignored. */
export function parseShot(data: unknown): ShotInput | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (typeof d.bowId !== 'string' || typeof d.arrowId !== 'string') return null;
  return { bowId: d.bowId, arrowId: d.arrowId, yawDeg: num(d.yawDeg), pitchDeg: num(d.pitchDeg), draw: num(d.draw), holdMs: num(d.holdMs) };
}

export function shootAction(state: ArcheryState, playerId: string, data: unknown, nowMs: number, secretSeed: number): ActionOutcome {
  const input = parseShot(data);
  if (!input) return { ok: false, reason: 'bad_payload' };
  return applyShot(state, playerId, input, { nowMs, secretSeed });
}

export function timeoutAction(state: ArcheryState, kind: 'ready' | 'shot', nowMs: number): ActionOutcome {
  return applyTimeout(state, kind, nowMs);
}

/** The next timer the server must run, or null when the match is over. */
export function nextTimer(state: ArcheryState): { kind: 'ready' | 'shot'; atMs: number } | null {
  const st = status(state);
  if (st.over) return null;
  if (st.phase === 'awaiting_ready') return { kind: 'ready', atMs: st.readyDeadline! };
  return { kind: 'shot', atMs: st.shotDeadline! };
}

/** winner is undefined for a draw (a safety stop), so the tenant sees a draw and not an arbitrary win. */
export function gameOverInfo(state: ArcheryState): { winner: string | undefined; reason: string } {
  const reason = state.endReason === 'forfeit' ? 'forfeit' : state.endReason === 'safety' ? 'draw' : 'game_over';
  return { winner: state.winner ?? undefined, reason };
}

/** What a room keeps so the match can be recorded: how it started and every action in order. Plain JSON, so Redis keeps it. */
export interface MatchLog {
  setup?: { players: [string, string]; seed: number; nowMs: number; config: ArcheryState['config'] };
  actions?: ArcheryAction[];
}

/** The setup to log for a match that has just been created (its first state). */
export function setupOf(state: ArcheryState): NonNullable<MatchLog['setup']> {
  return { players: [state.players[0], state.players[1]], seed: state.seed, nowMs: state.phaseSince, config: state.config };
}

export function logAction(gd: MatchLog, action: ArcheryAction): void {
  (gd.actions ??= []).push(action);
}

/**
 * A player left or resigned before the match ended: the opponent wins. Returns the finished state and logs the `leave`, or null when
 * the match is already over (or the id is not in it) and there is nothing to do.
 */
export function leaveAction(gd: MatchLog & { match: ArcheryState }, playerId: string): ArcheryState | null {
  const r = removePlayer(gd.match, playerId);
  if (!r.ok) return null;
  logAction(gd, { type: 'leave', playerId });
  return r.state;
}

/**
 * What the tenant is sent when a match ends: every action in order (`moves`), how the match started (`setup`), the final state
 * without flight paths (`snapshot`) and the rules version, built by the rules package by replaying the actions so the two always
 * agree. If the room has no log or the log is not a legal game, falls back to what the room holds.
 */
export function matchRecordOf(gd: MatchLog & { match: ArcheryState }): Record<string, unknown> {
  if (gd.setup && gd.actions) {
    const built = buildMatchRecord(gd.setup, gd.actions);
    if (built.ok) return { moves: built.record.moves, setup: built.record.setup, snapshot: built.record.snapshot, rulesVersion: built.record.rulesVersion };
    console.error(`[archery] the stored actions are not a legal game (${built.reason} at action ${built.at}); sending the room's own state`);
  }
  return { moves: gd.actions ?? [], ...(gd.setup ? { setup: gd.setup } : {}), snapshot: compactState(gd.match), rulesVersion: RULES_VERSION };
}
