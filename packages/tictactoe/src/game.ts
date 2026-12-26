import { BOARD_SIZE, FIRST_MARK, WINNING_LINES } from './rules';
import { RULES_VERSION } from './version';
import type { Cell, Mark, MatchRecordResult, MoveResult, TttMove, TttState, TttStatus } from './types';

/** A fresh game: empty board, X to move. */
export function initialState(): TttState {
  return { board: new Array<Cell>(BOARD_SIZE).fill(null), turn: FIRST_MARK };
}

export function otherMark(mark: Mark): Mark {
  return mark === 'X' ? 'O' : 'X';
}

/** Shape check for state that came from storage or the network. Does not check move counts. */
export function isTttState(value: unknown): value is TttState {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as { board?: unknown; turn?: unknown };
  if (v.turn !== 'X' && v.turn !== 'O') return false;
  if (!Array.isArray(v.board) || v.board.length !== BOARD_SIZE) return false;
  return v.board.every((c) => c === null || c === 'X' || c === 'O');
}

/** Win, draw or still going. */
export function status(state: TttState): TttStatus {
  for (const line of WINNING_LINES) {
    const [a, b, c] = line;
    const mark = state.board[a];
    if (mark && mark === state.board[b] && mark === state.board[c]) {
      return { over: true, winner: mark, reason: 'line', winningLine: [a, b, c] };
    }
  }
  if (state.board.every((cell) => cell !== null)) {
    return { over: true, winner: null, reason: 'draw', winningLine: null };
  }
  return { over: false };
}

/** Every legal move for the player to move (empty once the game is over). */
export function legalMoves(state: TttState): TttMove[] {
  if (status(state).over) return [];
  const moves: TttMove[] = [];
  for (let cell = 0; cell < BOARD_SIZE; cell++) {
    if (state.board[cell] === null) moves.push({ cell });
  }
  return moves;
}

/**
 * Apply a move. Never mutates `state`. Accepts untrusted input: anything that is
 * not an integer cell 0 to 8 is rejected with 'bad_cell'.
 */
export function applyMove(state: TttState, move: TttMove): MoveResult {
  if (status(state).over) return { ok: false, reason: 'game_over' };

  const cell = (move as { cell?: unknown } | null | undefined)?.cell;
  if (typeof cell !== 'number' || !Number.isInteger(cell) || cell < 0 || cell >= BOARD_SIZE) {
    return { ok: false, reason: 'bad_cell' };
  }
  if (state.board[cell] !== null) return { ok: false, reason: 'occupied' };

  const board = state.board.slice();
  board[cell] = state.turn;
  return {
    ok: true,
    state: { board, turn: otherMark(state.turn) },
    events: [{ type: 'placed', mark: state.turn, cell }],
  };
}

/**
 * The record of a finished (or abandoned) match, built by replaying `moves` from a fresh game, so the snapshot always
 * agrees with the moves. A move that is not legal at its turn gives `{ ok: false, at }` instead of a record.
 */
export function buildMatchRecord(moves: readonly number[]): MatchRecordResult {
  let state = initialState();
  for (let i = 0; i < moves.length; i++) {
    const result = applyMove(state, { cell: moves[i] });
    if (!result.ok) return { ok: false, reason: result.reason, at: i };
    state = result.state;
  }
  return { ok: true, record: { moves: moves.slice(), snapshot: state, rulesVersion: RULES_VERSION } };
}
