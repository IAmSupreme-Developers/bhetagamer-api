import { landingRow, cellIndex } from './board';
import {
  DEFAULT_COLS, DEFAULT_ROWS, DEFAULT_WIN_LENGTH, FIRST_DISC, MAX_DIMENSION, MIN_WIN_LENGTH,
} from './rules';
import { RULES_VERSION } from './version';
import type { C4Config, C4Move, C4State, C4Status, Cell, Disc, MatchRecordResult, MoveResult } from './types';

function isInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

/** Why a board setting is not allowed, or null when it is fine. */
function configProblem(rows: unknown, cols: unknown, winLength: unknown): string | null {
  if (!isInt(rows) || rows < 1 || rows > MAX_DIMENSION) return `rows must be an integer from 1 to ${MAX_DIMENSION}`;
  if (!isInt(cols) || cols < 1 || cols > MAX_DIMENSION) return `cols must be an integer from 1 to ${MAX_DIMENSION}`;
  if (!isInt(winLength) || winLength < MIN_WIN_LENGTH || winLength > Math.max(rows, cols)) {
    return `winLength must be an integer from ${MIN_WIN_LENGTH} up to the larger of rows and cols (${Math.max(rows, cols)})`;
  }
  return null;
}

/**
 * A fresh game: empty board, red to move. With no argument it is the standard 6 x 7 board with a
 * win length of 4. Throws a RangeError for settings that make no sense (this is a programming error,
 * not player input).
 */
export function initialState(config?: C4Config): C4State {
  const rows = config?.rows ?? DEFAULT_ROWS;
  const cols = config?.cols ?? DEFAULT_COLS;
  const winLength = config?.winLength ?? DEFAULT_WIN_LENGTH;
  const problem = configProblem(rows, cols, winLength);
  if (problem) throw new RangeError(problem);
  return { rows, cols, winLength, board: new Array<Cell>(rows * cols).fill(null), turn: FIRST_DISC };
}

export function otherDisc(disc: Disc): Disc {
  return disc === 'red' ? 'yellow' : 'red';
}

/** Shape check for state that came from storage or the network. Does not check disc counts or gravity. */
export function isC4State(value: unknown): value is C4State {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.turn !== 'red' && v.turn !== 'yellow') return false;
  if (configProblem(v.rows, v.cols, v.winLength) !== null) return false;
  if (!Array.isArray(v.board) || v.board.length !== (v.rows as number) * (v.cols as number)) return false;
  return v.board.every((c) => c === null || c === 'red' || c === 'yellow');
}

/** The disc that fills `winLength` cells starting at `start` and stepping by `step`, or null. */
function lineDisc(board: Cell[], start: number, step: number, length: number): Disc | null {
  const first = board[start];
  if (!first) return null;
  for (let k = 1; k < length; k++) {
    if (board[start + k * step] !== first) return null;
  }
  return first;
}

function lineCells(start: number, step: number, length: number): number[] {
  const cells: number[] = [];
  for (let k = 0; k < length; k++) cells.push(start + k * step);
  return cells;
}

/**
 * Win, draw or still going. The first line found wins the report: rows (top to bottom, left to right),
 * then columns, then down-right diagonals, then down-left diagonals. This is the scan order the server
 * has always used, so `winningCells` is identical on both sides even for a line longer than winLength.
 */
export function status(state: C4State): C4Status {
  const { rows, cols, winLength: n, board } = state;
  const found = (start: number, step: number): C4Status | null => {
    const winner = lineDisc(board, start, step, n);
    return winner ? { over: true, winner, reason: 'line', winningCells: lineCells(start, step, n) } : null;
  };

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c <= cols - n; c++) {
      const hit = found(cellIndex(r, c, cols), 1);
      if (hit) return hit;
    }
  }
  for (let r = 0; r <= rows - n; r++) {
    for (let c = 0; c < cols; c++) {
      const hit = found(cellIndex(r, c, cols), cols);
      if (hit) return hit;
    }
  }
  for (let r = 0; r <= rows - n; r++) {
    for (let c = 0; c <= cols - n; c++) {
      const hit = found(cellIndex(r, c, cols), cols + 1);
      if (hit) return hit;
    }
  }
  for (let r = 0; r <= rows - n; r++) {
    for (let c = n - 1; c < cols; c++) {
      const hit = found(cellIndex(r, c, cols), cols - 1);
      if (hit) return hit;
    }
  }
  if (board.every((cell) => cell !== null)) {
    return { over: true, winner: null, reason: 'draw', winningCells: null };
  }
  return { over: false };
}

/** The columns that can still take a disc (empty once the game is over). */
export function legalColumns(state: C4State): number[] {
  if (status(state).over) return [];
  const columns: number[] = [];
  for (let column = 0; column < state.cols; column++) {
    if (landingRow(state, column) !== -1) columns.push(column);
  }
  return columns;
}

/** Every legal move for the player to move (empty once the game is over). */
export function legalMoves(state: C4State): C4Move[] {
  return legalColumns(state).map((column) => ({ column }));
}

/**
 * Apply a move. Never mutates `state`. Accepts untrusted input: anything that is not an integer
 * column inside the board is rejected with 'bad_column'; a full column gives 'column_full'.
 */
export function applyMove(state: C4State, move: C4Move): MoveResult {
  if (status(state).over) return { ok: false, reason: 'game_over' };

  const column = (move as { column?: unknown } | null | undefined)?.column;
  if (typeof column !== 'number' || !Number.isInteger(column) || column < 0 || column >= state.cols) {
    return { ok: false, reason: 'bad_column' };
  }
  const row = landingRow(state, column);
  if (row === -1) return { ok: false, reason: 'column_full' };

  const index = cellIndex(row, column, state.cols);
  const board = state.board.slice();
  board[index] = state.turn;
  return {
    ok: true,
    state: { rows: state.rows, cols: state.cols, winLength: state.winLength, board, turn: otherDisc(state.turn) },
    events: [{ type: 'dropped', disc: state.turn, column, row, index }],
  };
}

/** Shorthand for applyMove(state, { column }). */
export function drop(state: C4State, column: number): MoveResult {
  return applyMove(state, { column });
}

/**
 * The record of a played match, built by replaying its columns from a fresh game (same board settings as the match; the
 * standard 6 x 7, four in a row, when `config` is left out). The tenant keeps what this returns, so it must agree with the
 * rules: a move that is not legal at its turn gives `{ ok: false, reason, at }` instead of a record, with `at` the index of
 * the first such move. Throws RangeError for impossible board settings, like `initialState`.
 */
export function buildMatchRecord(moves: readonly number[], config?: C4Config): MatchRecordResult {
  let state = initialState(config);
  for (let i = 0; i < moves.length; i++) {
    const result = applyMove(state, { column: moves[i]! });
    if (!result.ok) return { ok: false, reason: result.reason, at: i };
    state = result.state;
  }
  return { ok: true, record: { moves: moves.slice(), snapshot: state, rulesVersion: RULES_VERSION } };
}
