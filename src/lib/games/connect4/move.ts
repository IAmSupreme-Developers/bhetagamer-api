/**
 * The one server-side step of a Connect 4 move, on the plain data the room stores
 * ({ board, currentPlayer }). All rules come from @beta-gamer/connect4; this only translates
 * between the room's stored game data and the package, so it can be tested without sockets.
 *
 * Rooms are always the standard 6 x 7 board with 4 in a row (nothing per-room customises it),
 * so the dimensions are the package's defaults rather than something stored per room.
 */
import { applyMove, status, isC4State, DEFAULT_ROWS, DEFAULT_COLS, DEFAULT_WIN_LENGTH } from '@beta-gamer/connect4';
import type { Cell, Disc } from '@beta-gamer/connect4';

export interface C4MoveOutcome {
  board: Cell[];
  currentPlayer: Disc;
  /** The landing cell (row * cols + column): what the handler has always called `position`. */
  position: number;
  winner: Disc | null;
  winningCells: number[] | null;
  isDraw: boolean;
}

/**
 * Returns the new game data fields, or null if the move is not legal: a column that is not on the
 * board, a full column, a corrupt stored board, or a game that is already over.
 */
export function playMove(board: Cell[], currentPlayer: Disc, column: number): C4MoveOutcome | null {
  const state = { rows: DEFAULT_ROWS, cols: DEFAULT_COLS, winLength: DEFAULT_WIN_LENGTH, board, turn: currentPlayer };
  if (!isC4State(state)) return null;

  const moved = applyMove(state, { column });
  if (!moved.ok) return null;

  const s = status(moved.state);
  return {
    board: moved.state.board,
    currentPlayer: moved.state.turn,
    position: moved.events[0]!.index,
    winner: s.over ? s.winner : null,
    winningCells: s.over ? s.winningCells : null,
    isDraw: s.over && s.reason === 'draw',
  };
}
