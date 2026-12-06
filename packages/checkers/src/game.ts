import { cellIndex, cellRowCol, crowningRow, isDarkSquare } from './board';
import { FIRST_PLAYER, NO_PROGRESS_PLIES, SQUARES } from './rules';
import type { CkEvent, CkMove, CkState, CkStatus, Cell, MoveResult, Piece, Player } from './types';

type Dir = readonly [number, number];
const KING_DIRS: readonly Dir[] = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const RED_MAN_DIRS: readonly Dir[] = [[-1, -1], [-1, 1]]; // up the board
const BLACK_MAN_DIRS: readonly Dir[] = [[1, -1], [1, 1]]; // down the board

function dirsFor(piece: Piece): readonly Dir[] {
  if (piece.type === 'king') return KING_DIRS;
  return piece.player === 'red' ? RED_MAN_DIRS : BLACK_MAN_DIRS;
}

export function otherPlayer(player: Player): Player {
  return player === 'red' ? 'black' : 'red';
}

/** The standard opening: 12 men each on the dark squares, red (bottom) to move. */
export function initialState(): CkState {
  const board: Cell[] = new Array<Cell>(SQUARES).fill(null);
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      if ((row + col) % 2 !== 1) continue;
      if (row < 3) board[cellIndex(row, col)] = { player: 'black', type: 'man' };
      else if (row > 4) board[cellIndex(row, col)] = { player: 'red', type: 'man' };
    }
  }
  return { board, turn: FIRST_PLAYER, halfmoveClock: 0 };
}

function isPiece(value: unknown): value is Piece {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (v.player === 'red' || v.player === 'black') && (v.type === 'man' || v.type === 'king');
}

/** Shape check for state that came from storage or the network. Pieces must sit on dark squares. */
export function isCkState(value: unknown): value is CkState {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.turn !== 'red' && v.turn !== 'black') return false;
  if (typeof v.halfmoveClock !== 'number' || !Number.isInteger(v.halfmoveClock) || v.halfmoveClock < 0) return false;
  if (!Array.isArray(v.board) || v.board.length !== SQUARES) return false;
  for (let i = 0; i < SQUARES; i++) {
    const cell = v.board[i];
    if (cell === null) continue;
    if (!isPiece(cell) || !isDarkSquare(i)) return false;
  }
  return true;
}

// ── Move generation ──────────────────────────────────────────────────────────────────────────────

/**
 * Every capture chain for the piece standing on `from`. Depth first, never mutating the board.
 * Captured pieces stay on the board until the chain ends, so they block landing squares and cannot be jumped twice;
 * the origin square counts as empty because the piece has left it. A man that lands on its crowning row ends there.
 */
function chainsFrom(board: readonly Cell[], from: number, piece: Piece): CkMove[] {
  const out: CkMove[] = [];
  const path: number[] = [];
  const captured: number[] = [];
  const dirs = dirsFor(piece);
  const crown = crowningRow(piece.player);

  const walk = (pos: number): void => {
    const { row, col } = cellRowCol(pos);
    let extended = false;
    for (const [dr, dc] of dirs) {
      const landRow = row + 2 * dr;
      const landCol = col + 2 * dc;
      if (landRow < 0 || landRow > 7 || landCol < 0 || landCol > 7) continue;
      const mid = cellIndex(row + dr, col + dc);
      const land = cellIndex(landRow, landCol);
      const over = board[mid];
      if (!over || over.player === piece.player || captured.indexOf(mid) !== -1) continue;
      if (board[land] !== null && land !== from) continue;
      extended = true;
      path.push(land);
      captured.push(mid);
      if (piece.type === 'man' && landRow === crown) {
        out.push({ from, path: path.slice(), captures: captured.slice() });
      } else {
        walk(land);
      }
      path.pop();
      captured.pop();
    }
    if (!extended && captured.length > 0) out.push({ from, path: path.slice(), captures: captured.slice() });
  };

  walk(from);
  return out;
}

/** Every legal turn for the side to move (the forced-capture rule applied), ignoring whether the game is over. */
function generate(state: CkState): CkMove[] {
  const { board, turn } = state;
  const captures: CkMove[] = [];
  for (let sq = 0; sq < SQUARES; sq++) {
    const piece = board[sq];
    if (piece && piece.player === turn) captures.push(...chainsFrom(board, sq, piece));
  }
  if (captures.length > 0) return captures;

  const quiet: CkMove[] = [];
  for (let sq = 0; sq < SQUARES; sq++) {
    const piece = board[sq];
    if (!piece || piece.player !== turn) continue;
    const { row, col } = cellRowCol(sq);
    for (const [dr, dc] of dirsFor(piece)) {
      const r = row + dr;
      const c = col + dc;
      if (r < 0 || r > 7 || c < 0 || c > 7) continue;
      const to = cellIndex(r, c);
      if (board[to] === null) quiet.push({ from: sq, path: [to], captures: [] });
    }
  }
  return quiet;
}

function analyse(state: CkState): { status: CkStatus; moves: CkMove[] } {
  const moves = generate(state);
  if (moves.length === 0) return { status: { over: true, winner: otherPlayer(state.turn), reason: 'no_moves' }, moves };
  let theirs = 0;
  for (const cell of state.board) if (cell && cell.player !== state.turn) theirs++;
  if (theirs === 0) return { status: { over: true, winner: state.turn, reason: 'no_pieces' }, moves: [] };
  if (state.halfmoveClock >= NO_PROGRESS_PLIES) return { status: { over: true, winner: null, reason: 'no_progress' }, moves: [] };
  return { status: { over: false }, moves };
}

/**
 * Win, draw or still going. The side to move loses when it has no legal move (this covers having no pieces);
 * 'no_pieces' is the same win reported when the side that just moved has taken every opposing piece in a loaded position;
 * 'no_progress' is the draw by NO_PROGRESS_PLIES.
 */
export function status(state: CkState): CkStatus {
  return analyse(state).status;
}

/**
 * Every legal move for the side to move, already filtered for the forced-capture rule (empty once the game is over).
 * Pass `from` to keep only the moves of the piece on that square.
 */
export function legalMoves(state: CkState, from?: number): CkMove[] {
  const moves = analyse(state).moves;
  return from === undefined ? moves : moves.filter((m) => m.from === from);
}

// ── Applying a move ──────────────────────────────────────────────────────────────────────────────

function sameList(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function isSquare(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < SQUARES;
}

function isMoveShape(move: unknown): move is { from: number; path: number[]; captures?: number[] } {
  if (typeof move !== 'object' || move === null) return false;
  const m = move as Record<string, unknown>;
  if (!isSquare(m.from)) return false;
  if (!Array.isArray(m.path) || m.path.length === 0 || !m.path.every(isSquare)) return false;
  if (m.captures !== undefined && !(Array.isArray(m.captures) && m.captures.every(isSquare))) return false;
  return true;
}

/**
 * Apply a move. Never mutates `state`. Accepts untrusted input: the move is matched against the legal moves by
 * `from`, `path` and `captures`, and the matched legal move is what gets applied, so a client can never choose what
 * is captured. Anything that is not exactly one legal move is rejected with 'illegal_move'.
 */
export function applyMove(state: CkState, move: CkMove): MoveResult {
  const { status: st, moves } = analyse(state);
  if (st.over) return { ok: false, reason: 'game_over' };
  if (!isMoveShape(move)) return { ok: false, reason: 'illegal_move' };

  const wanted = move.captures ?? [];
  let match: CkMove | null = null;
  for (const m of moves) {
    if (m.from === move.from && sameList(m.path, move.path) && sameList(m.captures, wanted)) {
      match = m;
      break;
    }
  }
  if (!match) return { ok: false, reason: 'illegal_move' };

  const piece = state.board[match.from]!;
  const last = match.path[match.path.length - 1]!;
  const board = state.board.slice();
  board[match.from] = null;
  for (const sq of match.captures) board[sq] = null;
  const promoted = piece.type === 'man' && cellRowCol(last).row === crowningRow(piece.player);
  board[last] = { player: piece.player, type: promoted ? 'king' : piece.type };

  const events: CkEvent[] = [{ type: 'moved', player: piece.player, from: match.from, to: last, path: match.path.slice() }];
  if (match.captures.length > 0) events.push({ type: 'captured', player: piece.player, squares: match.captures.slice() });
  if (promoted) events.push({ type: 'promoted', player: piece.player, square: last });

  const progress = match.captures.length > 0 || piece.type === 'man';
  return {
    ok: true,
    state: { board, turn: otherPlayer(state.turn), halfmoveClock: progress ? 0 : state.halfmoveClock + 1 },
    events,
  };
}
