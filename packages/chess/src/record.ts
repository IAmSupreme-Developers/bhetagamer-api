import { Chess } from 'chess.js';
import { afterMove, startClocks } from './clock';
import { resolveChessConfig } from './config';
import { boardResult, colorOf, other } from './moves';
import { RULES_VERSION } from './version';
import type { ChessConfig, ChessResult, Clocks, Color, MoveInput } from './types';

/**
 * One thing that happened in a match, in the order it happened. A move carries the time the player took (`elapsedMs`, measured by the
 * server) because the clock is part of the result. `auto` marks a move the server played for an AFK player (see maxAutoMoves).
 * `timeout`: the side to move ran out of time. `afk`: the side to move forfeited for sitting out the AFK timeout.
 */
export type ChessAction =
  | { type: 'move'; move: MoveInput; elapsedMs: number; auto?: boolean }
  | { type: 'timeout' }
  | { type: 'afk' }
  | { type: 'resign'; color: Color }
  | { type: 'draw' }
  | { type: 'leave'; color: Color };

/** How the match started. `config` is the tenant's gameRules (or an already resolved config); it is resolved and bounded here. */
export interface ChessMatchSetup {
  config?: unknown;
}

export interface ChessSnapshot {
  fen: string;
  /** The whole game from the opening. (The server's `pgn` field is the same whole game since 28 Dec 2026: see STATUS.md.) */
  pgn: string;
  /** SAN, in order. */
  moves: string[];
  clocks: Clocks;
  result: ChessResult | null;
}

export interface ChessMatchRecord {
  setup: { config: ChessConfig };
  moves: ChessAction[];
  snapshot: ChessSnapshot;
  rulesVersion: string;
}

export type ChessRecordRejection = 'invalid_move' | 'game_over' | 'bad_action';

export type MatchRecordResult =
  | { ok: true; record: ChessMatchRecord }
  | { ok: false; reason: ChessRecordRejection; /** Index in `moves` of the first action that is not legal. */ at: number };

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isColor = (v: unknown): v is Color => v === 'white' || v === 'black';

/**
 * The record of a played match, built by replaying its actions from the opening with chess.js. An action that is not legal at its
 * point (an illegal move, anything after the game ended, an unknown kind) gives `{ ok: false, reason, at }` instead of a record, `at`
 * being the index of the first such action. A move that flags the mover's clock ends the game by timeout even though the move itself
 * is on the board, and that is checked BEFORE the board result (a flagged checkmating move loses on time): both are how the server
 * has always judged it.
 */
export function buildMatchRecord(setup: ChessMatchSetup | undefined, moves: ReadonlyArray<ChessAction>): MatchRecordResult {
  const config = resolveChessConfig(setup?.config);
  const g = new Chess();
  let clocks = startClocks(config);
  let result: ChessResult | null = null;
  const kept: ChessAction[] = [];
  const sans: string[] = [];

  for (let i = 0; i < moves.length; i++) {
    const a = moves[i] as ChessAction | null | undefined;
    if (typeof a !== 'object' || a === null) return { ok: false, reason: 'bad_action', at: i };
    if (result) return { ok: false, reason: 'game_over', at: i };
    const mover = colorOf(g.turn());

    if (a.type === 'move' && isNum(a.elapsedMs) && a.move !== undefined && a.move !== null) {
      let m;
      try { m = g.move(a.move as never); } catch { return { ok: false, reason: 'invalid_move', at: i }; }
      if (!m || m.san === '--' || m.flags === '-') return { ok: false, reason: 'invalid_move', at: i }; // a null move is not a chess move
      sans.push(m.san);
      const t = afterMove(clocks, mover, a.elapsedMs, config);
      clocks = t.clocks;
      if (t.flagged) result = { winner: other(mover), reason: 'timeout' };
      else result = boardResult(g, mover, config.repetition);
      kept.push({ type: 'move', move: m.san, elapsedMs: Math.max(0, a.elapsedMs), ...(a.auto ? { auto: true } : {}) });
    } else if (a.type === 'timeout') {
      clocks = { ...clocks, [mover]: 0 };
      result = { winner: other(mover), reason: 'timeout' };
      kept.push({ type: 'timeout' });
    } else if (a.type === 'afk') {
      result = { winner: other(mover), reason: 'afk_timeout' };
      kept.push({ type: 'afk' });
    } else if (a.type === 'resign' && isColor(a.color)) {
      result = { winner: other(a.color), reason: 'resignation' };
      kept.push({ type: 'resign', color: a.color });
    } else if (a.type === 'draw') {
      result = { winner: null, reason: 'draw by agreement' };
      kept.push({ type: 'draw' });
    } else if (a.type === 'leave' && isColor(a.color)) {
      result = { winner: other(a.color), reason: 'disconnect' };
      kept.push({ type: 'leave', color: a.color });
    } else {
      return { ok: false, reason: 'bad_action', at: i };
    }
  }
  return {
    ok: true,
    record: { setup: { config }, moves: kept, snapshot: { fen: g.fen(), pgn: g.pgn(), moves: sans, clocks, result }, rulesVersion: RULES_VERSION },
  };
}
