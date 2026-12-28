import { resolvePoolConfig } from './config';
import { round } from './mathx';
import { simulateShot } from './shot';
import { initialState } from './state';
import { RULES_VERSION } from './version';
import type { PoolBall, PoolConfig, PoolState } from './types';

/**
 * One thing that happened in a match, in the order it happened. `shot` carries exactly the player's input (power, rotation, and where the
 * cue ball was placed under ball in hand); `auto` marks a shot the server played for an AFK player (see maxAutoShots). `afk`: the player
 * to shoot forfeited for sitting out the AFK timeout. `leave`: that player disconnected and did not come back.
 */
export type PoolAction =
  | { type: 'shot'; player: 0 | 1; power: number; rotation: number; cue?: { x: number; y: number }; auto?: boolean }
  | { type: 'afk' }
  | { type: 'resign'; player: 0 | 1 }
  | { type: 'leave'; player: 0 | 1 };

export interface PoolMatchSetup {
  /** The tenant's gameRules (or an already resolved config); resolved and bounded here. */
  config?: unknown;
}

export interface PoolResult {
  winner: 0 | 1 | null;
  reason: 'victory' | 'afk_timeout' | 'resignation' | 'disconnect';
}

/** What one shot did. `after` is the board after it (every ball `[x, y, inHole]`, positions to 2 decimals), only when boards are asked for. */
export interface PoolShotSummary {
  player: 0 | 1;
  firstHit: string | null;
  potted: string[];
  foul: boolean;
  auto?: boolean;
  after?: Array<[number, number, 0 | 1]>;
}

export interface PoolSnapshot {
  state: PoolState;
  shots: PoolShotSummary[];
  result: PoolResult | null;
}

export interface PoolMatchRecord {
  setup: { config: PoolConfig };
  moves: PoolAction[];
  snapshot: PoolSnapshot;
  rulesVersion: string;
}

export type PoolRecordRejection = 'invalid_move' | 'game_over' | 'bad_action' | 'not_your_turn';

export type MatchRecordResult =
  | { ok: true; record: PoolMatchRecord }
  | { ok: false; reason: PoolRecordRejection; /** Index in `moves` of the first action that is not legal. */ at: number };

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPlayer = (v: unknown): v is 0 | 1 => v === 0 || v === 1;

function boardOf(balls: ReadonlyArray<PoolBall>): Array<[number, number, 0 | 1]> {
  return balls.map(b => [round(b.x, 2), round(b.y, 2), b.inHole ? 1 : 0]);
}

/**
 * The record of a played match, built by replaying its actions from the rack with the same simulation the players ran. An action that
 * is not legal at its point (a shot out of turn or with a bad power, anything after the game ended, an unknown kind) gives
 * `{ ok: false, reason, at }` instead of a record. `boards: true` adds the board after every shot (bigger, for a tenant that wants the
 * chain; the replay can always rebuild it from `moves`).
 */
export function buildMatchRecord(setup: PoolMatchSetup | undefined, moves: ReadonlyArray<PoolAction>, opts?: { boards?: boolean }): MatchRecordResult {
  const config = resolvePoolConfig(setup?.config);
  let state = initialState();
  let result: PoolResult | null = null;
  const kept: PoolAction[] = [];
  const shots: PoolShotSummary[] = [];

  for (let i = 0; i < moves.length; i++) {
    const a = moves[i] as PoolAction | null | undefined;
    if (typeof a !== 'object' || a === null) return { ok: false, reason: 'bad_action', at: i };
    if (result) return { ok: false, reason: 'game_over', at: i };

    if (a.type === 'shot' && isPlayer(a.player) && isNum(a.power) && isNum(a.rotation)) {
      if (a.player !== state.turn) return { ok: false, reason: 'not_your_turn', at: i };
      const cue = a.cue && isNum(a.cue.x) && isNum(a.cue.y) ? { x: a.cue.x, y: a.cue.y } : undefined;
      const r = simulateShot(state, { power: a.power, rotation: a.rotation, ...(cue ? { cue } : {}) });
      if (!r.ok) return { ok: false, reason: r.reason === 'game_over' ? 'game_over' : 'invalid_move', at: i };
      state = r.state;
      const first = r.events.find(e => e.type === 'first_hit');
      const s: PoolShotSummary = {
        player: a.player,
        firstHit: first && first.type === 'first_hit' ? first.color : null,
        potted: r.events.filter(e => e.type === 'pot').map(e => (e.type === 'pot' ? e.id : '')),
        foul: r.outcome.foul,
        ...(a.auto ? { auto: true } : {}),
        ...(opts?.boards ? { after: boardOf(state.balls) } : {}),
      };
      shots.push(s);
      kept.push({ type: 'shot', player: a.player, power: a.power, rotation: a.rotation, ...(cue ? { cue } : {}), ...(a.auto ? { auto: true } : {}) });
      if (state.gameOver) result = { winner: state.winner, reason: 'victory' };
    } else if (a.type === 'afk') {
      result = { winner: state.turn === 0 ? 1 : 0, reason: 'afk_timeout' };
      kept.push({ type: 'afk' });
    } else if (a.type === 'resign' && isPlayer(a.player)) {
      result = { winner: a.player === 0 ? 1 : 0, reason: 'resignation' };
      kept.push({ type: 'resign', player: a.player });
    } else if (a.type === 'leave' && isPlayer(a.player)) {
      result = { winner: a.player === 0 ? 1 : 0, reason: 'disconnect' };
      kept.push({ type: 'leave', player: a.player });
    } else {
      return { ok: false, reason: 'bad_action', at: i };
    }
  }
  return { ok: true, record: { setup: { config }, moves: kept, snapshot: { state, shots, result }, rulesVersion: RULES_VERSION } };
}

/** Rebuild a record from its own moves and check it says the same thing. A tenant (or a cheat check) can run this on any record it received. */
export function verifyMatchRecord(record: PoolMatchRecord): { ok: true } | { ok: false; reason: PoolRecordRejection | 'mismatch'; at?: number } {
  if (!record || !Array.isArray(record.moves) || !record.snapshot || !Array.isArray(record.snapshot.shots)) return { ok: false, reason: 'mismatch' };
  const boards = record.snapshot.shots.some(s => s.after !== undefined);
  const r = buildMatchRecord({ config: record.setup && record.setup.config }, record.moves, { boards });
  if (!r.ok) return { ok: false, reason: r.reason, at: r.at };
  return JSON.stringify(r.record.snapshot) === JSON.stringify(record.snapshot) ? { ok: true } : { ok: false, reason: 'mismatch' };
}
