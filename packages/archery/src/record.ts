import { applyReady, applyShot, applyTimeout, createMatch, removePlayer } from './match';
import { RULES_VERSION } from './version';
import type { ArcheryConfig, ArcheryState, RejectReason, ShotInput } from './types';

/**
 * One thing that happened in a match, in the order it happened. Every action carries the server's clock reading (`nowMs`), because
 * `ready` cannot happen before the pause is over and a shot's hold time is capped by the time the server saw. A shot also carries the
 * `secretSeed` the server picked for it (public once the shot is taken), so replaying needs no randomness.
 * `timeout` is a timer the server ran (`ready`: aiming starts anyway; `shot`: a dud auto-shot). `leave` is a player quitting.
 */
export type ArcheryAction =
  | { type: 'ready'; playerId: string; nowMs: number }
  | { type: 'shot'; playerId: string; nowMs: number; secretSeed: number; input: ShotInput }
  | { type: 'timeout'; kind: 'ready' | 'shot'; nowMs: number }
  | { type: 'leave'; playerId: string };

/** How the match started: the two players in seat order, the seed and clock reading it began with, and the (tenant) config. */
export interface ArcheryMatchSetup {
  players: [string, string];
  seed: number;
  nowMs: number;
  config?: unknown;
}

/**
 * What a finished match is recorded as (the server sends it to the tenant in the `game.ended` webhook, which keeps it).
 * `setup` is the match as it started (with the full config), `moves` every action in order, `snapshot` the final state with the
 * flight paths dropped (the paths are only for animation and would make the record large; they can be rebuilt by replaying).
 * Replaying `moves` from `setup` gives the full final state back; `buildMatchRecord` guarantees it.
 */
export interface ArcheryMatchRecord {
  setup: { players: [string, string]; seed: number; nowMs: number; config: ArcheryConfig };
  moves: ArcheryAction[];
  snapshot: ArcheryState;
  rulesVersion: string;
}

export type ArcheryRecordRejection = RejectReason | 'bad_action' | 'bad_setup';

export type MatchRecordResult =
  | { ok: true; record: ArcheryMatchRecord }
  | { ok: false; reason: ArcheryRecordRejection; /** Index in `moves` of the first action that is not legal (-1 for a bad setup). */ at: number };

/** The state without the flight paths. Everything the totals and the result depend on is kept. */
export function compactState(state: ArcheryState): ArcheryState {
  const s = JSON.parse(JSON.stringify(state)) as ArcheryState;
  for (const rec of s.history) rec.result.path = [];
  return s;
}

/**
 * The record of a played match, built by replaying its actions from the start. An action that is not legal at its point (a ready
 * before the pause is over, a shot out of turn, an action after the match is over, a leaver who is not in the match, anything that
 * is not one of the four action types) gives `{ ok: false, reason, at }` instead of a record, `at` being the index of the first such
 * action. A setup `createMatch` refuses gives `{ ok: false, reason: 'bad_setup', at: -1 }`.
 */
export function buildMatchRecord(setup: ArcheryMatchSetup, moves: ReadonlyArray<ArcheryAction>): MatchRecordResult {
  if (!setup || typeof setup !== 'object') return { ok: false, reason: 'bad_setup', at: -1 };
  const created = createMatch(setup.players, { seed: setup.seed, nowMs: setup.nowMs, config: setup.config });
  if (!created.ok) return { ok: false, reason: 'bad_setup', at: -1 };
  let state = created.state;
  const kept: ArcheryAction[] = [];

  for (let i = 0; i < moves.length; i++) {
    const a = moves[i] as ArcheryAction | null | undefined;
    if (typeof a !== 'object' || a === null) return { ok: false, reason: 'bad_action', at: i };
    let r;
    if (a.type === 'ready' && typeof a.playerId === 'string') {
      r = applyReady(state, a.playerId, a.nowMs);
      if (r.ok) kept.push({ type: 'ready', playerId: a.playerId, nowMs: a.nowMs });
    } else if (a.type === 'shot' && typeof a.playerId === 'string' && a.input && typeof a.input === 'object') {
      r = applyShot(state, a.playerId, a.input, { nowMs: a.nowMs, secretSeed: a.secretSeed });
      if (r.ok) kept.push({ type: 'shot', playerId: a.playerId, nowMs: a.nowMs, secretSeed: a.secretSeed, input: { bowId: a.input.bowId, arrowId: a.input.arrowId, yawDeg: a.input.yawDeg, pitchDeg: a.input.pitchDeg, draw: a.input.draw, holdMs: a.input.holdMs } });
    } else if (a.type === 'timeout' && (a.kind === 'ready' || a.kind === 'shot')) {
      r = applyTimeout(state, a.kind, a.nowMs);
      if (r.ok) kept.push({ type: 'timeout', kind: a.kind, nowMs: a.nowMs });
    } else if (a.type === 'leave' && typeof a.playerId === 'string') {
      r = removePlayer(state, a.playerId);
      if (r.ok) kept.push({ type: 'leave', playerId: a.playerId });
    } else {
      return { ok: false, reason: 'bad_action', at: i };
    }
    if (!r.ok) return { ok: false, reason: r.reason, at: i };
    state = r.state;
  }
  return {
    ok: true,
    record: {
      setup: { players: [setup.players[0], setup.players[1]], seed: setup.seed >>> 0, nowMs: setup.nowMs, config: created.state.config },
      moves: kept,
      snapshot: compactState(state),
      rulesVersion: RULES_VERSION,
    },
  };
}
