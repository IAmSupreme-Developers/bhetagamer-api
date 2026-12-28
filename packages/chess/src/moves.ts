import { Chess } from 'chess.js';
import type { ChessMove, ChessResult, Color, MoveInput, MoveOutcome } from './types';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const colorOf = (turn: 'w' | 'b'): Color => (turn === 'w' ? 'white' : 'black');
export const other = (c: Color): Color => (c === 'white' ? 'black' : 'white');

/** A chess.js game rebuilt by playing `moves` (SAN) from the opening, or null when one of them is not legal there. */
export function replay(moves: ReadonlyArray<string>): Chess | null {
  const g = new Chess();
  for (const m of moves) {
    try { if (!g.move(m)) return null; } catch { return null; }
  }
  return g;
}

function toMove(m: { from: string; to: string; san: string; piece: string; color: 'w' | 'b'; flags: string; captured?: string; promotion?: string; lan: string; before: string; after: string }): ChessMove {
  const out: ChessMove = { from: m.from, to: m.to, san: m.san, piece: m.piece, color: m.color, flags: m.flags, lan: m.lan, before: m.before, after: m.after };
  if (m.captured) out.captured = m.captured;
  if (m.promotion) out.promotion = m.promotion;
  return out;
}

/**
 * How the board ends the game after the move that was just made, in the words the server has always used. Threefold repetition only
 * counts when `repetition` is true (chess.js would count it whenever the game has history, which the server's own way of reading the
 * position from the FEN never has).
 */
export function boardResult(g: Chess, mover: Color, repetition = false): ChessResult | null {
  if (g.isCheckmate()) return { winner: mover, reason: 'checkmate' };
  if (g.isStalemate()) return { winner: null, reason: 'stalemate' };
  if (g.isDrawByFiftyMoves() || g.isInsufficientMaterial() || (repetition && g.isThreefoldRepetition())) return { winner: null, reason: 'draw' };
  return null;
}

/**
 * Play one move on a position.
 *
 * `fen` is the position. `input` is what the client sent: SAN ("Nf3"), or { from, to, promotion }. `earlier` is the moves played so
 * far (SAN), needed ONLY for threefold repetition: when it is given AND `repetition` is true the game is rebuilt from the opening so
 * repetitions can be counted. Without it (the server's long-standing way) the position is read from the FEN alone, history is empty,
 * and repetition is never seen. The result is the same either way for every other rule.
 */
export function tryMove(fen: string, input: MoveInput, opts: { earlier?: ReadonlyArray<string>; repetition?: boolean } = {}): MoveOutcome {
  let g: Chess;
  let moves: string[] = [];
  try {
    if (opts.repetition && opts.earlier) {
      const rebuilt = replay(opts.earlier);
      if (!rebuilt || rebuilt.fen() !== new Chess(fen).fen()) return { ok: false, reason: 'bad_fen' };
      g = rebuilt; moves = [...opts.earlier];
    } else {
      g = new Chess(fen);
      if (opts.earlier) moves = [...opts.earlier];
    }
  } catch {
    return { ok: false, reason: 'bad_fen' };
  }
  const mover = colorOf(g.turn());
  if (g.isGameOver()) return { ok: false, reason: 'game_over' };
  let m;
  try { m = g.move(input as never); } catch { return { ok: false, reason: 'invalid_move' }; }
  // chess.js also accepts a "null move" ('--', or null itself) that passes the turn. It is not a chess move, and the original server
  // let any player use it to skip their turn (see STATUS.md). Refused here.
  if (!m || m.san === '--' || m.flags === '-') return { ok: false, reason: 'invalid_move' };
  moves.push(m.san);
  const result = boardResult(g, mover, !!(opts.repetition && opts.earlier));
  return {
    ok: true, move: toMove(m), fen: g.fen(), moves,
    isCheck: g.isCheck(), isCheckmate: g.isCheckmate(), isStalemate: g.isStalemate(), isDraw: g.isDraw() || result?.reason === 'draw',
    result,
  };
}

/** The legal moves of a position, optionally only those from one square. */
export function legalMoves(fen: string, from?: string): ChessMove[] {
  let g: Chess;
  try { g = new Chess(fen); } catch { return []; }
  // Filtered here, not with chess.js's `square` option: that option leaves out the disambiguation ('Ra6' for 'Raa6'), so the SAN of a move
  // would depend on whether a from-square was asked for.
  const list = g.moves({ verbose: true });
  return list.filter((m) => !from || m.from === from).map((m) => toMove(m as never));
}

/**
 * The move played for a player who ran out the AFK timeout when the match allows automatic moves. Deterministic: the legal moves are
 * put in a fixed order (SAN, alphabetical) and one is picked from `ply` alone, so a recorded match replays the same way. It is a plain,
 * unhelpful move on purpose (like archery's dud shot): it keeps the game moving, it does not play for the player.
 */
export function autoMove(fen: string, ply: number): string | null {
  const sans = legalMoves(fen).map((m) => m.san).sort();
  if (sans.length === 0) return null;
  const x = (Math.imul((ply | 0) + 1, 2654435761) >>> 0) % sans.length;
  return sans[x]!;
}

/** The mirror of a square, for drawing the board from black's side ('a1' to 'h8'). */
export function flipSquare(square: string): string {
  const f = square.charCodeAt(0) - 97, r = parseInt(square.slice(1), 10) - 1;
  if (!(f >= 0 && f < 8 && r >= 0 && r < 8) || square.length !== 2) return square;
  return String.fromCharCode(97 + (7 - f)) + String(8 - r);
}
