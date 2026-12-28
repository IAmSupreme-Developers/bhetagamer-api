import { Chess } from 'chess.js';
import type { ChessMatchRecord } from './record';
import type { ChessResult, Color } from './types';

/**
 * Move ratings, the way a game review shows them: every move is compared with the best move in its position and called best, excellent,
 * good, an inaccuracy, a mistake or a blunder, and each player gets an accuracy, an average centipawn loss, a grade and a performance rating.
 *
 * The package does the arithmetic only. An ENGINE (Stockfish, in the bots service) supplies one evaluation per position; this file turns the
 * list of evaluations into ratings. It has no engine, no clock and no randomness, so the same evaluations always give the same report.
 * It uses Math.exp/Math.log, which are not bit-identical across JS engines: reports are computed once on a server and stored, never
 * replayed on a client to agree with it, so that is fine here (it is NOT fine for rules, which is why the other files avoid them).
 */

/** One position's evaluation, from WHITE's point of view. Give `cp` (centipawns, + is good for White) or `mate` (+n White mates in n, -n Black mates in n). `best` is the engine's best move there, in SAN. */
export interface EvalInput {
  cp?: number;
  mate?: number;
  best?: string;
}

export type MoveLabel = 'best' | 'excellent' | 'good' | 'inaccuracy' | 'mistake' | 'blunder';

export interface PositionToEvaluate {
  /** The position before move `ply` (0-based); the last entry is the position after the final move. */
  fen: string;
  ply: number;
  /** Set when the game is over on the board here (checkmate, stalemate, a drawn position): no engine needed, use this evaluation. */
  terminal?: { cp: number };
}

export interface RatedMove {
  ply: number;
  color: Color;
  san: string;
  /** Evaluation (centipawns, White's view, clamped to +-1000) before and after the move. */
  evalBefore: number;
  evalAfter: number;
  /** Centipawns the mover gave up (0 or more, a mate counts as 1000). */
  lossCp: number;
  /** The mover's winning chance (0 to 100) before and after, and what the move cost. */
  winBefore: number;
  winAfter: number;
  lossPct: number;
  label: MoveLabel;
  /** 0 to 100, the move's accuracy. */
  accuracy: number;
  /** The engine's best move there (SAN), when it was given. */
  best?: string;
}

export interface PlayerReport {
  color: Color;
  moves: number;
  /** Average centipawn loss per move. */
  acpl: number;
  /** 0 to 100. */
  accuracy: number;
  counts: Record<MoveLabel, number>;
  /** 1 (beginner) to 5 (expert), the same scale the server's PlayerGrader uses. */
  grade: number;
  /** Elo-style number estimated from acpl. A rough, UNCALIBRATED curve (see performanceFromAcpl): fine to compare players, not to quote as a real rating. */
  performanceRating: number;
  /** The move that cost the most winning chance, if any move cost anything. */
  worst?: { ply: number; san: string; lossPct: number };
  /** Mean time per move in ms (only from a match record). */
  avgMoveMs?: number;
}

export interface GameReport {
  moves: RatedMove[];
  white: PlayerReport;
  black: PlayerReport;
  plies: number;
  /** Only from a match record. */
  result?: ChessResult | null;
  /** The ply after which the evaluation changed most (the turning point), if the game had any change. */
  biggestSwing?: { ply: number; san: string; swingCp: number };
}

export type RateRejection = 'bad_moves' | 'bad_evals' | 'illegal_move';
export type RateOutcome = { ok: true; report: GameReport } | { ok: false; reason: RateRejection; at?: number };

/** Evaluations are cut to this many centipawns, so one mate or one huge swing cannot drown the rest of a game's average. */
export const CP_CLAMP = 1000;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (n: number, lo: number, hi: number) => (n < lo ? lo : n > hi ? hi : n);

/** One evaluation as centipawns from White's view, clamped; null when it is not a usable evaluation. */
export function toCp(e: EvalInput | null | undefined): number | null {
  if (!e || typeof e !== 'object') return null;
  if (isNum(e.mate) && e.mate !== 0) return e.mate > 0 ? CP_CLAMP : -CP_CLAMP;
  if (isNum(e.cp)) return clamp(e.cp, -CP_CLAMP, CP_CLAMP);
  return null;
}

/** The chance (0 to 100) for the side the centipawn value favours, with the logistic curve Lichess uses (0 cp is 50). */
export function winChance(cp: number): number {
  const c = clamp(cp, -CP_CLAMP, CP_CLAMP);
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * c)) - 1);
}

/** Accuracy of one move from the winning chance it cost, on Lichess's curve: no loss is 100, and it falls quickly as the loss grows. */
export function moveAccuracy(lossPct: number): number {
  return clamp(103.1668 * Math.exp(-0.04354 * lossPct) - 3.1669, 0, 100);
}

/** The label for a move that cost `lossPct` winning chance, unless it was the engine's own best move. */
export function labelFor(lossPct: number): MoveLabel {
  if (lossPct <= 0.3) return 'best';
  if (lossPct <= 2) return 'excellent';
  if (lossPct <= 5) return 'good';
  if (lossPct <= 10) return 'inaccuracy';
  if (lossPct <= 20) return 'mistake';
  return 'blunder';
}

/** 1 to 5 from accuracy. */
export function gradeFromAccuracy(accuracy: number): number {
  return accuracy < 50 ? 1 : accuracy < 65 ? 2 : accuracy < 78 ? 3 : accuracy < 90 ? 4 : 5;
}

/** Elo-style estimate from average centipawn loss: 3100 * e^(-0.01 * acpl), kept between 100 and 3000. A rough curve, not calibrated against real ratings. */
export function performanceFromAcpl(acpl: number): number {
  return Math.round(clamp(3100 * Math.exp(-0.01 * acpl), 100, 3000));
}

const stripMark = (san: string) => san.replace(/[+#?!]+$/g, '');

/**
 * The positions an engine has to evaluate for a game: one before every move plus the final one (`moves.length + 1`). A position where the
 * game is already over on the board carries its own evaluation (`terminal`), so the engine never has to be asked about it.
 * Returns null if a move is not legal from the opening.
 */
export function analysisPositions(moves: ReadonlyArray<string>): PositionToEvaluate[] | null {
  const g = new Chess();
  const out: PositionToEvaluate[] = [];
  for (let i = 0; i <= moves.length; i++) {
    out.push(positionOf(g, i));
    if (i === moves.length) break;
    try {
      if (!g.move(moves[i])) return null;
    } catch {
      return null;
    }
  }
  return out;
}

function positionOf(g: Chess, ply: number): PositionToEvaluate {
  const p: PositionToEvaluate = { fen: g.fen(), ply };
  if (g.isCheckmate()) p.terminal = { cp: g.turn() === 'w' ? -CP_CLAMP : CP_CLAMP }; // the side to move is mated
  else if (g.isStalemate() || g.isInsufficientMaterial() || g.isDrawByFiftyMoves()) p.terminal = { cp: 0 };
  return p;
}

const emptyCounts = (): Record<MoveLabel, number> => ({ best: 0, excellent: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 });

/**
 * Rates a whole game. `moves` is the SAN list from the opening, `evals` one evaluation per position (`moves.length + 1`, in the order of
 * analysisPositions; use each position's `terminal` where it has one). The first move that is not legal, or an evaluation that is missing or
 * not a number, gives a rejection instead of a report.
 */
export function rateGame(moves: ReadonlyArray<string>, evals: ReadonlyArray<EvalInput>, extra: { result?: ChessResult | null; avgMoveMs?: { white?: number; black?: number } } = {}): RateOutcome {
  if (!Array.isArray(moves) || moves.some((m) => typeof m !== 'string')) return { ok: false, reason: 'bad_moves' };
  if (!Array.isArray(evals) || evals.length !== moves.length + 1) return { ok: false, reason: 'bad_evals' };
  const cps: number[] = [];
  for (let i = 0; i < evals.length; i++) {
    const c = toCp(evals[i]);
    if (c === null) return { ok: false, reason: 'bad_evals', at: i };
    cps.push(c);
  }

  const g = new Chess();
  const rated: RatedMove[] = [];
  for (let i = 0; i < moves.length; i++) {
    const color: Color = g.turn() === 'w' ? 'white' : 'black';
    let played;
    try {
      played = g.move(moves[i]);
    } catch {
      return { ok: false, reason: 'illegal_move', at: i };
    }
    if (!played) return { ok: false, reason: 'illegal_move', at: i };
    const sign = color === 'white' ? 1 : -1;
    const lossCp = Math.max(0, sign * (cps[i] - cps[i + 1]));
    const winBefore = winChance(sign * cps[i]);
    const winAfter = winChance(sign * cps[i + 1]);
    const lossPct = Math.max(0, winBefore - winAfter);
    const best = evals[i].best;
    const isBest = typeof best === 'string' && stripMark(best) === stripMark(played.san);
    const m: RatedMove = {
      ply: i, color, san: played.san, evalBefore: cps[i], evalAfter: cps[i + 1], lossCp, winBefore, winAfter, lossPct,
      label: isBest ? 'best' : labelFor(lossPct), accuracy: isBest ? 100 : moveAccuracy(lossPct),
    };
    if (typeof best === 'string') m.best = best;
    rated.push(m);
  }

  const report: GameReport = {
    moves: rated,
    white: playerReport('white', rated, extra.avgMoveMs?.white),
    black: playerReport('black', rated, extra.avgMoveMs?.black),
    plies: moves.length,
  };
  if (extra.result !== undefined) report.result = extra.result;
  let swing: GameReport['biggestSwing'];
  for (const m of rated) {
    const s = Math.abs(m.evalAfter - m.evalBefore);
    if (s > 0 && (!swing || s > swing.swingCp)) swing = { ply: m.ply, san: m.san, swingCp: s };
  }
  if (swing) report.biggestSwing = swing;
  return { ok: true, report };
}

function playerReport(color: Color, all: RatedMove[], avgMoveMs: number | undefined): PlayerReport {
  const mine = all.filter((m) => m.color === color);
  const counts = emptyCounts();
  let loss = 0, acc = 0;
  let worst: PlayerReport['worst'];
  for (const m of mine) {
    counts[m.label]++;
    loss += m.lossCp;
    acc += m.accuracy;
    if (m.lossPct > 0 && (!worst || m.lossPct > worst.lossPct)) worst = { ply: m.ply, san: m.san, lossPct: m.lossPct };
  }
  const n = mine.length;
  const acpl = n ? loss / n : 0;
  const accuracy = n ? acc / n : 100;
  const r: PlayerReport = { color, moves: n, acpl, accuracy, counts, grade: gradeFromAccuracy(accuracy), performanceRating: performanceFromAcpl(acpl) };
  if (worst) r.worst = worst;
  if (avgMoveMs !== undefined) r.avgMoveMs = avgMoveMs;
  return r;
}

/**
 * Rates a finished match from its record (what buildMatchRecord returns): the moves come from the record's snapshot, the result and each
 * side's mean time per move come with it. `evals` is as for rateGame.
 */
export function rateMatchRecord(record: Pick<ChessMatchRecord, 'moves' | 'snapshot' | 'setup'>, evals: ReadonlyArray<EvalInput>): RateOutcome {
  const times: Record<Color, number[]> = { white: [], black: [] };
  let turn: Color = 'white';
  for (const a of record.moves) {
    if (a.type !== 'move') continue;
    times[turn].push(a.elapsedMs);
    turn = turn === 'white' ? 'black' : 'white';
  }
  const mean = (l: number[]) => (l.length ? Math.round(l.reduce((s, v) => s + v, 0) / l.length) : undefined);
  const avgMoveMs: { white?: number; black?: number } = {};
  const w = mean(times.white), b = mean(times.black);
  if (w !== undefined) avgMoveMs.white = w;
  if (b !== undefined) avgMoveMs.black = b;
  return rateGame(record.snapshot.moves, evals, { result: record.snapshot.result, avgMoveMs });
}
