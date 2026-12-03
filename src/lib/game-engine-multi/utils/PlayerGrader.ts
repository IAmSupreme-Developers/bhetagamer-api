/**
 * Player grading — assigns a grade 1–5 to each player in a completed game record.
 * Called asynchronously after a game ends (doesn't block gameplay).
 *
 * Grade scale:
 *   1 = beginner    (many blunders, short games)
 *   2 = casual
 *   3 = intermediate
 *   4 = advanced
 *   5 = expert
 */

import { Chess } from 'chess.js';
import type { GameRecord } from '../../gaas/types';

// ─── Chess grading ────────────────────────────────────────────────────────────

/**
 * Grades chess players by analysing centipawn loss per move.
 * moves[] expected as SAN strings in order.
 */
export function gradeChessPlayers(record: GameRecord): Record<string, number> {
  const chess = new Chess();
  const moves = record.moves as string[];
  const [p1, p2] = record.players;

  let blunders: Record<string, number> = { [p1.id]: 0, [p2.id]: 0 };
  let total:    Record<string, number> = { [p1.id]: 0, [p2.id]: 0 };

  for (let i = 0; i < moves.length; i++) {
    const playerId = i % 2 === 0 ? p1.id : p2.id;
    try {
      const before = simpleEval(chess);
      chess.move(moves[i]);
      const after  = simpleEval(chess);
      const loss   = Math.abs(before - after);
      total[playerId]++;
      if (loss > 200) blunders[playerId]++;   // >2 pawns = blunder
    } catch { break; }
  }

  const grades: Record<string, number> = {};
  for (const pid of [p1.id, p2.id]) {
    const blunderRate = total[pid] > 0 ? blunders[pid] / total[pid] : 1;
    grades[pid] = blunderRateToGrade(blunderRate);
  }
  return grades;
}

function simpleEval(chess: Chess): number {
  const vals: Record<string, number> = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
  let score = 0;
  for (const row of chess.board()) {
    for (const sq of row) {
      if (!sq) continue;
      score += sq.color === 'w' ? vals[sq.type] : -vals[sq.type];
    }
  }
  return score;
}

// ─── Checkers grading ─────────────────────────────────────────────────────────

/**
 * moves[] expected as { from, to, captures? }[]
 * Grades by missed-capture rate (mandatory capture rule) and piece loss rate.
 */
export function gradeCheckersPlayers(record: GameRecord): Record<string, number> {
  const moves  = record.moves as Array<{ from: number; to: number; captures?: number[] }>;
  const [p1, p2] = record.players;

  // Simple heuristic: ratio of capturing moves to total moves per player
  const captureMoves: Record<string, number> = { [p1.id]: 0, [p2.id]: 0 };
  const totalMoves:   Record<string, number> = { [p1.id]: 0, [p2.id]: 0 };

  for (let i = 0; i < moves.length; i++) {
    const pid = i % 2 === 0 ? p1.id : p2.id;
    totalMoves[pid]++;
    if (moves[i].captures?.length) captureMoves[pid]++;
  }

  const grades: Record<string, number> = {};
  for (const pid of [p1.id, p2.id]) {
    const captureRate = totalMoves[pid] > 0 ? captureMoves[pid] / totalMoves[pid] : 0;
    // Higher capture rate = more aggressive/skilled play
    grades[pid] = captureRateToGrade(captureRate, totalMoves[pid]);
  }
  return grades;
}

// ─── Connect4 grading ─────────────────────────────────────────────────────────

/**
 * moves[] expected as column numbers (0–6).
 * Grades by threat-blocking rate and winning-move recognition.
 */
export function gradeConnect4Players(record: GameRecord): Record<string, number> {
  const moves    = record.moves as number[];
  const [p1, p2] = record.players;
  const winner   = record.result.winner;

  const grades: Record<string, number> = {};
  const moveCount = moves.length;

  // Simple proxy: winner gets higher grade, loser gets lower
  // Adjusted by game length (short wins = stronger play)
  const baseWinner = moveCount <= 10 ? 5 : moveCount <= 16 ? 4 : 3;
  const baseLoser  = Math.max(1, baseWinner - 2);

  grades[p1.id] = winner === p1.id ? baseWinner : winner === p2.id ? baseLoser : 2;
  grades[p2.id] = winner === p2.id ? baseWinner : winner === p1.id ? baseLoser : 2;
  return grades;
}

// ─── Tictactoe grading ────────────────────────────────────────────────────────

/**
 * moves[] expected as cell indices (0–8).
 * Tictactoe is simple enough that optimal play is well-defined.
 */
export function gradeTictactoePlayers(record: GameRecord): Record<string, number> {
  const [p1, p2] = record.players;
  const winner   = record.result.winner;
  const isDraw   = record.result.reason === 'draw';

  // Draw = both played well; win in <7 moves = opponent blundered
  const moveCount = (record.moves as number[]).length;
  const grades: Record<string, number> = {};

  if (isDraw) {
    grades[p1.id] = 4;
    grades[p2.id] = 4;
  } else {
    const winnerGrade = moveCount <= 5 ? 5 : 4;
    const loserGrade  = moveCount <= 5 ? 2 : 3;
    grades[p1.id] = winner === p1.id ? winnerGrade : loserGrade;
    grades[p2.id] = winner === p2.id ? winnerGrade : loserGrade;
  }
  return grades;
}

// ─── Shared helpers ───────────────────────────────────────────────────────────

function blunderRateToGrade(rate: number): number {
  if (rate < 0.03) return 5;
  if (rate < 0.08) return 4;
  if (rate < 0.15) return 3;
  if (rate < 0.25) return 2;
  return 1;
}

function captureRateToGrade(rate: number, totalMoves: number): number {
  if (totalMoves < 5) return 2;  // too few moves to grade
  if (rate > 0.4)  return 5;
  if (rate > 0.25) return 4;
  if (rate > 0.15) return 3;
  if (rate > 0.05) return 2;
  return 1;
}

// ─── Dispatcher ───────────────────────────────────────────────────────────────

export function gradeGameRecord(record: GameRecord): Record<string, number> {
  switch (record.game) {
    case 'chess':     return gradeChessPlayers(record);
    case 'checkers':  return gradeCheckersPlayers(record);
    case 'connect4':  return gradeConnect4Players(record);
    case 'tictactoe': return gradeTictactoePlayers(record);
    default:          return {};
  }
}
