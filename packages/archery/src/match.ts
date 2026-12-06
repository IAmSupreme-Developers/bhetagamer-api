import type {
  ArcheryConfig, ArcheryEvent, ArcheryState, ArcheryStatus, MatchResult, ShotInput, ShotRecord,
} from './types';
import { resolveArcheryRules, BOWS, ARROWS } from './rules';
import { generateScene } from './scene';
import { simulateShot, validateInput } from './physics';
import { mixSeed } from './mathx';

function clone<T>(v: T): T { return JSON.parse(JSON.stringify(v)) as T; }
function other(i: 0 | 1): 0 | 1 { return i === 0 ? 1 : 0; }
function firstOfEnd(end: number): 0 | 1 { return (end % 2) as 0 | 1; }
function isInt(n: unknown): n is number { return typeof n === 'number' && isFinite(n) && Math.floor(n) === n; }

/** Start a match. `nowMs` is the caller's clock (the package never reads one). Overrides go through resolveArcheryRules. */
export function createMatch(
  players: [string, string], opts: { seed: number; nowMs: number; config?: unknown },
): MatchResult {
  if (!Array.isArray(players) || players.length !== 2 || typeof players[0] !== 'string' || typeof players[1] !== 'string'
    || !players[0] || !players[1] || players[0] === players[1]) return { ok: false, reason: 'bad_input' };
  if (!opts || !isInt(opts.seed) || !isInt(opts.nowMs)) return { ok: false, reason: 'bad_input' };
  const config = resolveArcheryRules(opts.config);
  const seed = opts.seed >>> 0;
  const scene = generateScene(config, seed, 0);
  const state: ArcheryState = {
    v: 1, config, players: [players[0], players[1]], seed, end: 0, turn: firstOfEnd(0),
    phase: 'awaiting_ready', phaseSince: opts.nowMs, scene, shotsInEnd: 0,
    endPoints: [0, 0], scores: [0, 0], endHistory: [], autoShots: [0, 0], history: [], winner: null, endReason: null,
  };
  return { ok: true, state, events: [{ type: 'end_started', end: 0, first: state.players[state.turn], scene }] };
}

function playerIndex(s: ArcheryState, id: string): 0 | 1 | -1 {
  return s.players[0] === id ? 0 : s.players[1] === id ? 1 : -1;
}

/** The next shooter says they are ready. Only legal in awaiting_ready and not before minPauseMs has passed. */
export function applyReady(state: ArcheryState, playerId: string, nowMs: number): MatchResult {
  if (state.phase === 'resolved') return { ok: false, reason: 'game_over' };
  if (!isInt(nowMs)) return { ok: false, reason: 'bad_input' };
  if (playerIndex(state, playerId) !== state.turn) return { ok: false, reason: 'not_your_turn' };
  if (state.phase !== 'awaiting_ready') return { ok: false, reason: 'wrong_phase' };
  if (nowMs - state.phaseSince < state.config.minPauseMs) return { ok: false, reason: 'too_early' };
  const s = clone(state);
  s.phase = 'aiming'; s.phaseSince = nowMs;
  return { ok: true, state: s, events: [{ type: 'ready', player: playerId, auto: false }] };
}

function finishShot(s: ArcheryState, rec: ShotRecord, idx: 0 | 1, nowMs: number, events: ArcheryEvent[]): void {
  s.history.push(rec);
  s.endPoints[idx] += rec.result.points;
  s.scores[idx] += rec.result.points;
  s.shotsInEnd += 1;
  events.push({ type: 'shot_resolved', player: rec.player, auto: rec.auto, secretSeed: rec.secretSeed, input: rec.input, result: rec.result, scores: [s.scores[0], s.scores[1]] });
  if (s.shotsInEnd < 2) {
    s.turn = other(idx); s.phase = 'awaiting_ready'; s.phaseSince = nowMs;
    return;
  }
  events.push({ type: 'end_over', end: s.end, endPoints: [s.endPoints[0], s.endPoints[1]], scores: [s.scores[0], s.scores[1]] });
  s.endHistory.push([s.endPoints[0], s.endPoints[1]]);
  const regulationDone = s.end + 1 >= s.config.ends;
  if (regulationDone && s.scores[0] !== s.scores[1]) {
    end(s, s.scores[0] > s.scores[1] ? s.players[0] : s.players[1], 'score', events); return;
  }
  if (regulationDone && s.end + 1 >= s.config.ends + s.config.shootOutMaxEnds) {
    end(s, null, 'safety', events); return;
  }
  s.end += 1; s.shotsInEnd = 0; s.endPoints = [0, 0];
  s.turn = firstOfEnd(s.end); s.phase = 'awaiting_ready'; s.phaseSince = nowMs;
  s.scene = generateScene(s.config, s.seed, s.end);
  events.push({ type: 'end_started', end: s.end, first: s.players[s.turn], scene: s.scene });
}

function end(s: ArcheryState, winner: string | null, reason: 'score' | 'forfeit' | 'safety', events: ArcheryEvent[]): void {
  s.phase = 'resolved'; s.winner = winner; s.endReason = reason;
  events.push({ type: 'match_over', winner, scores: [s.scores[0], s.scores[1]], reason });
}

/**
 * Take the shot. `secretSeed` is a 32-bit integer the server picks per shot (never sent before the shot).
 * `holdMs` is clamped to the time the server saw since aiming began (plus 250 ms grace).
 */
export function applyShot(
  state: ArcheryState, playerId: string, input: ShotInput, ctx: { nowMs: number; secretSeed: number },
): MatchResult {
  if (state.phase === 'resolved') return { ok: false, reason: 'game_over' };
  if (!ctx || !isInt(ctx.nowMs) || !isInt(ctx.secretSeed)) return { ok: false, reason: 'bad_input' };
  const idx = playerIndex(state, playerId);
  if (idx !== state.turn) return { ok: false, reason: 'not_your_turn' };
  if (state.phase !== 'aiming') return { ok: false, reason: 'wrong_phase' };
  const bad = validateInput(state.config, input);
  if (bad) return { ok: false, reason: bad };
  const seen = Math.max(0, ctx.nowMs - state.phaseSince) + 250;
  const used: ShotInput = { ...input, holdMs: Math.min(input.holdMs, seen, state.config.maxHoldMs) };
  const sim = simulateShot(state.config, state.scene, idx as 0 | 1, used, ctx.secretSeed >>> 0);
  if (!sim.ok) return { ok: false, reason: sim.reason };
  const s = clone(state);
  const events: ArcheryEvent[] = [];
  s.autoShots[idx] = 0;
  finishShot(s, { end: s.end, player: playerId, auto: false, input: used, secretSeed: ctx.secretSeed >>> 0, result: sim.shot }, idx as 0 | 1, ctx.nowMs, events);
  return { ok: true, state: s, events };
}

/** The dud used when the shot clock runs out: weak draw, flat aim, first bow and arrow. Lands on the floor. */
function autoInput(config: ArcheryConfig): ShotInput {
  return { bowId: BOWS[0]!.id, arrowId: ARROWS[0]!.id, yawDeg: 0, pitchDeg: 0, draw: config.autoShotDraw, holdMs: 0 };
}

/**
 * The server's timer fired. kind 'ready': the shooter took too long, aiming starts anyway (no penalty).
 * kind 'shot': an auto-shot (a dud) is fired for them; after maxAutoShots in a row they forfeit.
 */
export function applyTimeout(state: ArcheryState, kind: 'ready' | 'shot', nowMs: number): MatchResult {
  if (state.phase === 'resolved') return { ok: false, reason: 'game_over' };
  if (!isInt(nowMs) || (kind !== 'ready' && kind !== 'shot')) return { ok: false, reason: 'bad_input' };
  const idx = state.turn;
  const pid = state.players[idx];
  const s = clone(state);
  const events: ArcheryEvent[] = [];
  if (kind === 'ready') {
    if (state.phase !== 'awaiting_ready') return { ok: false, reason: 'wrong_phase' };
    s.phase = 'aiming'; s.phaseSince = nowMs;
    events.push({ type: 'ready', player: pid, auto: true });
    return { ok: true, state: s, events };
  }
  if (state.phase !== 'aiming') return { ok: false, reason: 'wrong_phase' };
  const input = autoInput(s.config);
  const sim = simulateShot(s.config, s.scene, idx, input, mixSeed(s.seed, s.history.length + 1000));
  if (!sim.ok) return { ok: false, reason: sim.reason };
  s.autoShots[idx] += 1;
  const count = s.autoShots[idx];
  finishShot(s, { end: s.end, player: pid, auto: true, input, secretSeed: 0, result: sim.shot }, idx, nowMs, events);
  events.push({ type: 'autoshot', player: pid, count, max: s.config.maxAutoShots });
  if (count >= s.config.maxAutoShots && s.phase !== 'resolved') {
    const winner = s.players[other(idx)];
    events.push({ type: 'forfeit', player: pid, winner, why: 'autoshots' });
    end(s, winner, 'forfeit', events);
  }
  return { ok: true, state: s, events };
}

/** A player left. The opponent wins. */
export function removePlayer(state: ArcheryState, playerId: string): MatchResult {
  if (state.phase === 'resolved') return { ok: false, reason: 'game_over' };
  const idx = playerIndex(state, playerId);
  if (idx === -1) return { ok: false, reason: 'bad_input' };
  const s = clone(state);
  const events: ArcheryEvent[] = [];
  const winner = s.players[other(idx as 0 | 1)];
  events.push({ type: 'forfeit', player: playerId, winner, why: 'left' });
  end(s, winner, 'forfeit', events);
  return { ok: true, state: s, events };
}

export function status(state: ArcheryState): ArcheryStatus {
  const over = state.phase === 'resolved';
  return {
    phase: state.phase, over, winner: state.winner, draw: over && state.winner === null,
    end: state.end, turn: over ? null : state.players[state.turn], scores: [state.scores[0], state.scores[1]],
    readyAvailableAt: state.phase === 'awaiting_ready' ? state.phaseSince + state.config.minPauseMs : null,
    readyDeadline: state.phase === 'awaiting_ready' ? state.phaseSince + state.config.readyTimeoutMs : null,
    shotDeadline: state.phase === 'aiming' ? state.phaseSince + state.config.shotClockMs : null,
  };
}

export function toWire(state: ArcheryState): ArcheryState { return clone(state); }

export function isArcheryState(x: unknown): x is ArcheryState {
  if (!x || typeof x !== 'object') return false;
  const s = x as Record<string, any>;
  return s.v === 1 && Array.isArray(s.players) && s.players.length === 2 && typeof s.players[0] === 'string'
    && typeof s.players[1] === 'string' && (s.turn === 0 || s.turn === 1)
    && (s.phase === 'awaiting_ready' || s.phase === 'aiming' || s.phase === 'resolved')
    && typeof s.phaseSince === 'number' && isInt(s.end) && isInt(s.seed) && isInt(s.shotsInEnd)
    && !!s.config && typeof s.config === 'object' && !!s.scene && typeof s.scene === 'object'
    && Array.isArray(s.scores) && s.scores.length === 2 && Array.isArray(s.endPoints) && s.endPoints.length === 2
    && Array.isArray(s.autoShots) && Array.isArray(s.history) && Array.isArray(s.endHistory);
}

/** Rebuild a state from stored JSON. Returns null if it does not look like an archery state. */
export function fromWire(x: unknown): ArcheryState | null {
  return isArcheryState(x) ? clone(x) : null;
}
